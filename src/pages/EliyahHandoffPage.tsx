import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import {
  Send,
  Check,
  CheckCheck,
  UserPlus,
  Upload,
  Search,
  Copy,
  Eye,
  EyeOff,
  Settings,
  RotateCcw,
  RefreshCw,
  Phone,
  AlertCircle,
  Edit3,
  Save,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { buildDigitalMenuUrl } from '../lib/whatsappFormat';
import { TableExportActions } from '../components/TableExportActions';
import {
  DEFAULT_ELIYAH_HANDOFF_TEMPLATE,
  loadStorefrontConfig,
  saveStorefrontConfig,
} from '../lib/storefrontConfig';
import {
  buildHandoffWhatsAppUrl,
  clearHandoffSent,
  formatDisplayPhone,
  formatHandoffTimestamp,
  loadHandoffStore,
  markHandoffSent,
  normalizeIsraeliPhone,
  parseBulkHandoffLines,
  renderHandoffMessage,
  saveHandoffStore,
  upsertHandoffContact,
  type HandoffStoreMap,
} from '../lib/handoffStore';
import type { AdminTab } from '../components/Layout';
import type { Order, User } from '../types';

interface EliyahHandoffPageProps {
  onNavigate?: (tab: AdminTab) => void;
}

type FilterMode = 'pending' | 'sent' | 'all';
type AddTab = 'quick' | 'bulk';

interface MergedHandoffCustomer {
  phone: string; // normalized local e.g. 0543362775
  waPhone: string; // 972543362775
  name: string;
  handoffSentAt?: string;
  inSystemUsers: boolean;
  userId?: number;
}

export function EliyahHandoffPage({ onNavigate }: EliyahHandoffPageProps) {
  const [users, setUsers] = useState<User[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [handoffMap, setHandoffMap] = useState<HandoffStoreMap>(() => loadHandoffStore());
  const [loading, setLoading] = useState(true);

  const [filterMode, setFilterMode] = useState<FilterMode>('pending');
  const [search, setSearch] = useState('');
  const [addTab, setAddTab] = useState<AddTab>('quick');

  // הוספה מהירה
  const [quickPhone, setQuickPhone] = useState('');
  const [quickName, setQuickName] = useState('');
  const [savingQuick, setSavingQuick] = useState(false);

  // הדבקה מרוכזת
  const [bulkText, setBulkText] = useState('');
  const [importingBulk, setImportingBulk] = useState(false);

  // תצוגה מקדימה, עריכה מהירה והודעות מערכת
  const [previewOpen, setPreviewOpen] = useState(false);
  const [editingMsg, setEditingMsg] = useState(false);
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [templateText, setTemplateText] = useState<string>(
    () => loadStorefrontConfig().eliyahHandoffTemplate
  );
  const orderLink = buildDigitalMenuUrl();
  const renderedMessage = useMemo(
    () => renderHandoffMessage(templateText, orderLink),
    [templateText, orderLink]
  );

  const handleSaveTemplateInline = () => {
    const cfg = loadStorefrontConfig();
    saveStorefrontConfig({ ...cfg, eliyahHandoffTemplate: templateText });
    setEditingMsg(false);
    setFeedback({ type: 'ok', text: 'נוסח ההודעה נשמר ויישלח כך בהודעות הבאות' });
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, oRes] = await Promise.all([
        apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
        apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
      ]);
      setUsers((uRes.users || []).filter((u) => u.role === 'customer'));
      setOrders(oRes.orders || []);
      setHandoffMap(loadHandoffStore());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // איחוד ודה-דופליקציה לפי מספר טלפון מנורמל (לקוחות מערכת + הזמנות קיימות + מאגר העברה)
  const mergedCustomers = useMemo<MergedHandoffCustomer[]>(() => {
    const byPhone = new Map<string, MergedHandoffCustomer>();

    // 1. לקוחות רשומים במערכת
    for (const u of users) {
      const norm = normalizeIsraeliPhone(u.phone);
      if (!norm) continue;
      const saved = handoffMap[norm.local];
      byPhone.set(norm.local, {
        phone: norm.local,
        waPhone: norm.wa,
        name: (u.name || saved?.name || '').trim(),
        handoffSentAt: saved?.handoffSentAt,
        inSystemUsers: true,
        userId: u.id,
      });
    }

    // 2. טלפונים מהזמנות קיימות (למקרה שלקוח הזמין בלי כרטיס לקוח)
    for (const o of orders) {
      if (o.order_type === 'charity' || o.status === 'cancelled' || o.status === 'deleted_by_vendor') continue;
      const norm = normalizeIsraeliPhone(o.user_phone || '');
      if (!norm) continue;
      if (!byPhone.has(norm.local)) {
        const saved = handoffMap[norm.local];
        byPhone.set(norm.local, {
          phone: norm.local,
          waPhone: norm.wa,
          name: (o.recipient_name || saved?.name || '').trim(),
          handoffSentAt: saved?.handoffSentAt,
          inSystemUsers: false,
        });
      }
    }

    // 3. אנשי קשר שנוספו ישירות דרך מסך ההעברה (ידנית / ייבוא)
    for (const rec of Object.values(handoffMap)) {
      const existing = byPhone.get(rec.phone);
      if (existing) {
        if (!existing.name && rec.name) existing.name = rec.name;
        if (!existing.handoffSentAt && rec.handoffSentAt) existing.handoffSentAt = rec.handoffSentAt;
      } else {
        byPhone.set(rec.phone, {
          phone: rec.phone,
          waPhone: rec.waPhone,
          name: rec.name,
          handoffSentAt: rec.handoffSentAt,
          inSystemUsers: false,
        });
      }
    }

    return Array.from(byPhone.values()).sort((a, b) => {
      // ממתינים קודם, אח״כ לפי שם/טלפון
      const aSent = a.handoffSentAt ? 1 : 0;
      const bSent = b.handoffSentAt ? 1 : 0;
      if (aSent !== bSent) return aSent - bSent;
      return (a.name || a.phone).localeCompare(b.name || b.phone, 'he');
    });
  }, [users, orders, handoffMap]);

  const stats = useMemo(() => {
    const total = mergedCustomers.length;
    const sent = mergedCustomers.filter((c) => Boolean(c.handoffSentAt)).length;
    const pending = total - sent;
    const pct = total > 0 ? Math.round((sent / total) * 100) : 0;
    return { total, sent, pending, pct };
  }, [mergedCustomers]);

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return mergedCustomers.filter((c) => {
      if (filterMode === 'pending' && c.handoffSentAt) return false;
      if (filterMode === 'sent' && !c.handoffSentAt) return false;
      if (!q) return true;
      if (c.name.toLowerCase().includes(q)) return true;
      if (qDigits && c.phone.includes(qDigits)) return true;
      return formatDisplayPhone(c.phone).includes(q);
    });
  }, [mergedCustomers, filterMode, search]);

  const quickNormalized = useMemo(() => normalizeIsraeliPhone(quickPhone), [quickPhone]);
  const quickExisting = useMemo(
    () => (quickNormalized ? mergedCustomers.find((c) => c.phone === quickNormalized.local) : undefined),
    [quickNormalized, mergedCustomers]
  );

  const bulkPreview = useMemo(() => parseBulkHandoffLines(bulkText), [bulkText]);

  const ensureCustomerInSystem = async (localPhone: string, name: string) => {
    const existsInUsers = users.some((u) => normalizeIsraeliPhone(u.phone)?.local === localPhone);
    if (existsInUsers) return false;
    try {
      const res = await apiFetch<{ user: User }>('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim() || `לקוח ${formatDisplayPhone(localPhone)}`,
          phone: localPhone,
          role: 'customer',
        }),
      });
      if (res?.user) {
        setUsers((prev) => [...prev, res.user]);
        return true;
      }
    } catch {
      // אם יצירת המשתמש נכשלה (למשל הרשאה), איש הקשר עדיין נשמר ב-handoffStore
    }
    return false;
  };

  const handleSendWhatsApp = (customer: { phone: string; waPhone: string; name: string }) => {
    const url = buildHandoffWhatsAppUrl(customer.waPhone, renderedMessage);
    window.open(url, '_blank', 'noopener,noreferrer');
    markHandoffSent(customer.phone, customer.name);
    setHandoffMap(loadHandoffStore());
  };

  const handleMarkSentManual = (customer: { phone: string; name: string }) => {
    markHandoffSent(customer.phone, customer.name);
    setHandoffMap(loadHandoffStore());
    setFeedback({
      type: 'ok',
      text: `${customer.name || formatDisplayPhone(customer.phone)} סומן ידנית כ״עודכן ✓״`,
    });
  };

  const handleUndoSent = (localPhone: string) => {
    clearHandoffSent(localPhone);
    setHandoffMap(loadHandoffStore());
  };

  const handleQuickSave = async (alsoSendWhatsApp: boolean) => {
    setFeedback(null);
    if (!quickNormalized) {
      setFeedback({ type: 'err', text: 'יש להזין מספר טלפון ישראלי תקין (למשל 054-336-2775)' });
      return;
    }
    setSavingQuick(true);
    try {
      const cleanName = quickName.trim();
      const res = upsertHandoffContact(quickNormalized.local, cleanName, 'manual');
      await ensureCustomerInSystem(quickNormalized.local, cleanName);

      if (alsoSendWhatsApp) {
        handleSendWhatsApp({
          phone: quickNormalized.local,
          waPhone: quickNormalized.wa,
          name: cleanName || quickExisting?.name || '',
        });
        setFeedback({
          type: 'ok',
          text: res.isNew
            ? `הלקוח (${formatDisplayPhone(quickNormalized.local)}) נשמר, סומן כעודכן ונפתח בוואטסאפ`
            : `הלקוח (${formatDisplayPhone(quickNormalized.local)}) כבר היה קיים — סומן כעודכן ונפתח בוואטסאפ`,
        });
      } else {
        setHandoffMap(loadHandoffStore());
        setFeedback({
          type: 'ok',
          text: res.isNew
            ? `הלקוח (${formatDisplayPhone(quickNormalized.local)}) נוסף לרשימה`
            : `המספר ${formatDisplayPhone(quickNormalized.local)} כבר קיים במאגר (ללא כפילות)`,
        });
      }
      setQuickPhone('');
      setQuickName('');
    } finally {
      setSavingQuick(false);
    }
  };

  const handleBulkImport = async () => {
    setFeedback(null);
    if (bulkPreview.valid.length === 0) {
      setFeedback({ type: 'err', text: 'לא נמצאו מספרי טלפון תקינים בטקסט שהודבק' });
      return;
    }
    setImportingBulk(true);
    try {
      const store = loadHandoffStore();
      const existingPhones = new Set(mergedCustomers.map((c) => c.phone));
      let addedCount = 0;
      let skippedCount = 0;

      for (const item of bulkPreview.valid) {
        if (existingPhones.has(item.phone.local)) {
          skippedCount += 1;
          // אם הגיע שם חדש ללקוח ללא שם, נעדכן בשקט בלי לשכפל
          if (item.name && store[item.phone.local] && !store[item.phone.local].name) {
            store[item.phone.local].name = item.name;
          }
          continue;
        }
        store[item.phone.local] = {
          phone: item.phone.local,
          waPhone: item.phone.wa,
          name: item.name,
          addedAt: new Date().toISOString(),
          source: 'import',
        };
        existingPhones.add(item.phone.local);
        addedCount += 1;
        await ensureCustomerInSystem(item.phone.local, item.name);
      }

      saveHandoffStore(store);
      setHandoffMap(loadHandoffStore());
      setBulkText('');

      const parts = [`נוספו ${addedCount} לקוחות חדשים`];
      if (skippedCount > 0) parts.push(`דולגו ${skippedCount} שכבר קיימים`);
      if (bulkPreview.invalidLines.length > 0) {
        parts.push(`${bulkPreview.invalidLines.length} שורות לא זוהו כטלפון`);
      }
      setFeedback({ type: 'ok', text: parts.join(' · ') });
    } finally {
      setImportingBulk(false);
    }
  };

  const handleCopyMessage = async () => {
    try {
      await navigator.clipboard.writeText(renderedMessage);
      setCopiedMsg(true);
      setTimeout(() => setCopiedMsg(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-4 pb-10">
      {/* כותרת + מונה התקדמות */}
      <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-sm p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-black text-[#1E140A] flex items-center gap-2">
              <Send className="w-5 h-5 text-emerald-600" />
              העברת לקוחות לאליה
            </h1>
            <p className="text-xs text-slate-600 font-semibold mt-0.5">
              שליחת הודעת העברת ניהול מסודרת בוואטסאפ, שמירה לפי טלפון ללא כפילויות ומעקב עדכון
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <TableExportActions
              compact
              onExportExcel={() =>
                downloadCsv(
                  `העברת-לקוחות-לאליה-${getIsraelTodayISO()}.csv`,
                  ['שם לקוח', 'טלפון', 'סטטוס', 'תאריך עדכון'],
                  mergedCustomers.map((c) => [
                    c.name || 'ללא שם',
                    formatDisplayPhone(c.phone),
                    c.handoffSentAt ? 'עודכן' : 'טרם עודכן',
                    c.handoffSentAt ? formatHandoffTimestamp(c.handoffSentAt) : '',
                  ])
                )
              }
            />
            <button
              type="button"
              onClick={() => void loadData()}
              className="p-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-slate-600 hover:bg-[#FAF6F0]"
              title="רענן רשימת לקוחות"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('settings')}
                className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold text-slate-700 hover:bg-[#FAF6F0] flex items-center gap-1.5"
              >
                <Settings className="w-3.5 h-3.5" />
                עריכת תבנית
              </button>
            )}
          </div>
        </div>

        {/* מונה התקדמות ברור */}
        <div className="rounded-2xl bg-gradient-to-l from-emerald-50 to-[#FAF6F0] border border-emerald-200/80 p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-black text-emerald-950">
              עודכנו <span className="text-emerald-700 text-lg tabular-nums">{stats.sent}</span> מתוך{' '}
              <span className="text-slate-900 text-lg tabular-nums">{stats.total}</span>
            </div>
            <div className="flex items-center gap-2 text-xs font-extrabold">
              <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 tabular-nums">
                נותרו {stats.pending}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white tabular-nums">
                {stats.pct}%
              </span>
            </div>
          </div>
          <div className="h-2.5 w-full rounded-full bg-white/90 border border-emerald-200 overflow-hidden">
            <div
              className="h-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${stats.pct}%` }}
            />
          </div>
        </div>

        {/* תצוגה מקדימה ועריכה מהירה להודעת המעבר */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditingMsg((v) => !v);
              setPreviewOpen(false);
            }}
            className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold flex items-center gap-1.5 transition-colors ${
              editingMsg
                ? 'border-[#C85A17] bg-[#C85A17] text-white'
                : 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100'
            }`}
          >
            <Edit3 className="w-3.5 h-3.5" />
            {editingMsg ? 'סגור עריכה' : 'ערוך הודעה'}
          </button>
          <button
            type="button"
            onClick={() => {
              setPreviewOpen((v) => !v);
              setEditingMsg(false);
            }}
            className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold text-slate-700 hover:bg-[#FAF6F0] flex items-center gap-1.5"
          >
            {previewOpen ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {previewOpen ? 'הסתר נוסח' : 'צפה בנוסח'}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyMessage()}
            className="px-3 py-1.5 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-bold text-emerald-800 hover:bg-emerald-100 flex items-center gap-1.5"
          >
            {copiedMsg ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedMsg ? 'הועתק ✓' : 'העתק הודעה'}
          </button>
        </div>

        {editingMsg && (
          <div className="p-3.5 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-extrabold text-amber-950">
                עריכת ההודעה שתישלח בוואטסאפ (השאר <code className="px-1 py-0.5 rounded bg-white border border-amber-200">[קישור להזמנות]</code> למיקום הקישור):
              </div>
              <button
                type="button"
                onClick={() => setTemplateText(DEFAULT_ELIYAH_HANDOFF_TEMPLATE)}
                className="text-[11px] font-bold text-amber-900 hover:underline"
              >
                שחזר נוסח מקורי
              </button>
            </div>
            <textarea
              rows={9}
              value={templateText}
              onChange={(e) => setTemplateText(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-amber-300 bg-white text-xs font-semibold leading-relaxed"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-600 font-semibold">
                כל שינוי כאן מתעדכן מיידית בשליחה הבאה
              </span>
              <button
                type="button"
                onClick={handleSaveTemplateInline}
                className="px-4 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" />
                שמור כברירת מחדל
              </button>
            </div>
          </div>
        )}

        {previewOpen && (
          <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-1.5">
            <div className="text-[11px] font-extrabold text-emerald-900">
              נוסח ההודעה שתישלח בוואטסאפ (כולל קישור ההזמנה האוטומטי):
            </div>
            <pre className="whitespace-pre-wrap font-sans text-xs text-slate-800 leading-relaxed bg-white/80 p-3 rounded-xl border border-emerald-100">
              {renderedMessage}
            </pre>
          </div>
        )}
      </div>

      {/* הוספה מהירה + הדבקה מרוכזת */}
      <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-sm p-4 sm:p-5 space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setAddTab('quick')}
            className={`py-2.5 px-3 rounded-2xl text-xs font-extrabold border flex items-center justify-center gap-1.5 transition-all ${
              addTab === 'quick'
                ? 'bg-[#2C1810] text-white border-[#2C1810] shadow-sm'
                : 'bg-[#FDFBF7] text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
            }`}
          >
            <UserPlus className="w-4 h-4" />
            הוספה מהירה לפי טלפון
          </button>
          <button
            type="button"
            onClick={() => setAddTab('bulk')}
            className={`py-2.5 px-3 rounded-2xl text-xs font-extrabold border flex items-center justify-center gap-1.5 transition-all ${
              addTab === 'bulk'
                ? 'bg-[#2C1810] text-white border-[#2C1810] shadow-sm'
                : 'bg-[#FDFBF7] text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
            }`}
          >
            <Upload className="w-4 h-4" />
            הדבקה מרוכזת (ייבוא)
          </button>
        </div>

        {feedback && (
          <div
            className={`px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-2 border ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCheck className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {addTab === 'quick' ? (
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  מספר טלפון (מפתח ייחודי) *
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    dir="ltr"
                    value={quickPhone}
                    onChange={(e) => setQuickPhone(e.target.value)}
                    placeholder="054-336-2775"
                    className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold text-right"
                  />
                </div>
                {quickPhone.trim() && (
                  <div className="mt-1 text-[11px] font-bold">
                    {!quickNormalized ? (
                      <span className="text-rose-600">מספר לא תקין — הזן 05X-XXX-XXXX</span>
                    ) : quickExisting ? (
                      <span className="text-amber-700">
                        כבר קיים במאגר ({quickExisting.name || formatDisplayPhone(quickExisting.phone)})
                        {quickExisting.handoffSentAt ? ' · כבר עודכן ✓' : ' · טרם עודכן'}
                      </span>
                    ) : (
                      <span className="text-emerald-700">
                        מספר חדש תקין ({formatDisplayPhone(quickNormalized.local)})
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  שם לקוח (אופציונלי)
                </label>
                <input
                  type="text"
                  value={quickName}
                  onChange={(e) => setQuickName(e.target.value)}
                  placeholder="למשל: דוד כהן"
                  className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={savingQuick || !quickNormalized}
                onClick={() => void handleQuickSave(true)}
                className="flex-1 min-w-[200px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-extrabold flex items-center justify-center gap-2 shadow-sm"
              >
                <Send className="w-4 h-4" />
                שמור ושלח בוואטסאפ
              </button>
              <button
                type="button"
                disabled={savingQuick || !quickNormalized}
                onClick={() => void handleQuickSave(false)}
                className="py-2.5 px-4 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] hover:bg-[#FAF6F0] disabled:opacity-50 text-slate-800 text-xs font-extrabold"
              >
                שמור לרשימה בלבד
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <label className="block text-[11px] font-bold text-slate-600">
              הדבק רשימת טלפונים (שורה לכל לקוח — טלפון בלבד, או שם וטלפון בכל סדר):
            </label>
            <textarea
              rows={5}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              placeholder={`050-1234567\nמשה כהן 052-9876543\n054-336-2775 - דוד לוי`}
              className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold leading-relaxed"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-bold text-slate-600">
                {bulkText.trim() ? (
                  <>
                    זוהו <span className="text-emerald-700 font-black">{bulkPreview.valid.length}</span> מספרים תקינים
                    {bulkPreview.invalidLines.length > 0 && (
                      <span className="text-amber-700"> · {bulkPreview.invalidLines.length} שורות לא תקינות</span>
                    )}
                  </>
                ) : (
                  'כפילויות מול המאגר הקיים יסוננו אוטומטית'
                )}
              </div>
              <button
                type="button"
                disabled={importingBulk || bulkPreview.valid.length === 0}
                onClick={() => void handleBulkImport()}
                className="px-4 py-2.5 rounded-xl bg-[#2C1810] hover:bg-[#3d2318] disabled:opacity-50 text-white text-xs font-extrabold flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                {importingBulk ? 'מייבא...' : 'ייבא למאגר (ללא כפילויות)'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* סינון + חיפוש + רשימת לקוחות */}
      <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-sm p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 bg-[#FAF6F0] p-1 rounded-2xl border border-[#E8D5BE]">
            {(
              [
                { id: 'pending', label: `טרם עודכנו (${stats.pending})` },
                { id: 'sent', label: `עודכנו (${stats.sent})` },
                { id: 'all', label: `הכל (${stats.total})` },
              ] as Array<{ id: FilterMode; label: string }>
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-extrabold transition-all ${
                  filterMode === tab.id
                    ? 'bg-white text-[#2C1810] shadow-sm border border-[#E8D5BE]'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="חיפוש לפי שם או טלפון..."
              className="w-full pr-9 pl-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
            />
          </div>
        </div>

        {loading ? (
          <div className="py-10 text-center text-xs font-bold text-slate-500">טוען רשימת לקוחות...</div>
        ) : filteredCustomers.length === 0 ? (
          <div className="py-10 text-center space-y-1">
            <div className="text-sm font-extrabold text-slate-700">
              {filterMode === 'pending' && stats.total > 0
                ? 'כל הלקוחות ברשימה כבר עודכנו! 🎉'
                : 'לא נמצאו לקוחות להצגה'}
            </div>
            <div className="text-xs text-slate-500">
              ניתן להוסיף מספר חדש למעלה או להחליף סינון ל״הכל״
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[#F0E4D4] border border-[#E8D5BE] rounded-2xl overflow-hidden">
            {filteredCustomers.map((c) => {
              const isSent = Boolean(c.handoffSentAt);
              return (
                <div
                  key={c.phone}
                  className={`px-3.5 py-2.5 flex items-center justify-between gap-2 transition-colors ${
                    isSent ? 'bg-emerald-50/50' : 'bg-white hover:bg-[#FDFBF7]'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-black text-[#1E140A] truncate">
                        {c.name || 'ללא שם'}
                      </span>
                      <span
                        dir="ltr"
                        className="text-xs font-bold text-slate-600 tabular-nums"
                      >
                        {formatDisplayPhone(c.phone)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 flex-wrap">
                      {isSent ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold">
                          <Check className="w-3 h-3" />
                          עודכן · {formatHandoffTimestamp(c.handoffSentAt)}
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-[10px] font-extrabold">
                          טרם עודכן
                        </span>
                      )}
                      {isSent && (
                        <button
                          type="button"
                          onClick={() => handleUndoSent(c.phone)}
                          className="text-[10px] font-bold text-slate-400 hover:text-slate-700 inline-flex items-center gap-0.5"
                          title="בטל סימון עודכן"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          בטל סימון
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0 flex items-center gap-1.5">
                    {!isSent && (
                      <button
                        type="button"
                        onClick={() => handleMarkSentManual(c)}
                        className="px-2.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-extrabold flex items-center gap-1 transition-all"
                        title="סמן ידנית שכבר נשלחה הודעה ללקוח זה"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>סמן כעודכן</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleSendWhatsApp(c)}
                      className={`px-3 py-2 rounded-xl text-xs font-extrabold flex items-center gap-1.5 transition-all ${
                        isSent
                          ? 'bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-50'
                          : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                      }`}
                    >
                      <Send className="w-3.5 h-3.5" />
                      {isSent ? 'שלח שוב' : 'שלח בוואטסאפ'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
