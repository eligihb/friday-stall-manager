import React, { useEffect, useMemo, useState } from 'react';
import { Send, Check, Users, Phone, FileText, Link2, CheckCheck, Edit3 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { buildClassicMenuRows, formatClassicMenuWhatsAppText } from '../lib/classicMenuFormat';
import { buildDigitalMenuUrl, buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { isProductVisibleToCustomers, loadStorefrontConfig } from '../lib/storefrontConfig';
import { markHandoffSent, renderHandoffMessage } from '../lib/handoffStore';
import { BottomSheet } from './BottomSheet';
import type { AdminProduct, BusinessSettings, Order, User } from '../types';

interface WhatsAppShareModalProps {
  open: boolean;
  onClose: () => void;
  onOpenHandoff?: () => void;
}

type ShareMode = 'menu' | 'link' | 'handoff';
type RecipientSource = 'registered' | 'ordered';

interface ShareRecipient {
  key: string;
  name: string;
  phone: string;
  source: RecipientSource;
}

export function WhatsAppShareModal({ open, onClose, onOpenHandoff }: WhatsAppShareModalProps) {
  const [mode, setMode] = useState<ShareMode>('menu');
  const [sourceTab, setSourceTab] = useState<RecipientSource>('registered');
  const [manualPhone, setManualPhone] = useState('');
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [settings, setSettings] = useState<BusinessSettings | undefined>(undefined);
  const [users, setUsers] = useState<User[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [sentKeys, setSentKeys] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [editingMsg, setEditingMsg] = useState(false);
  const [customMessage, setCustomMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    Promise.all([
      apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
      apiFetch<{ settings: BusinessSettings }>('/api/settings').catch(() => ({ settings: undefined })),
      apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
      apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
    ])
      .then(([pRes, sRes, uRes, oRes]) => {
        if (!active) return;
        setProducts(pRes.products || []);
        setSettings(sRes.settings);
        setUsers((uRes.users || []).filter((u) => u.role === 'customer'));
        setOrders(oRes.orders || []);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  const storefrontCfg = useMemo(() => loadStorefrontConfig(), [open]);
  const menuUrl = buildDigitalMenuUrl();
  const bizName = settings?.business_name || 'דוכן שישי תימני';

  const baseMessageText = useMemo(() => {
    if (mode === 'menu') {
      const visible = products.filter(
        (p) => p.is_active && isProductVisibleToCustomers(p.id, storefrontCfg)
      );
      const rows = buildClassicMenuRows(visible);
      return formatClassicMenuWhatsAppText(rows, {
        businessName: bizName,
        address: settings?.business_address,
        pickupHours: '08:00–13:00',
        menuUrl,
      });
    }
    if (mode === 'handoff') {
      return renderHandoffMessage(storefrontCfg.eliyahHandoffTemplate, menuUrl);
    }
    return (storefrontCfg.menuShareTemplate || '')
      .replace(/\{שם_עסק\}/g, bizName)
      .replace(/\{קישור\}/g, menuUrl)
      .trim();
  }, [mode, products, storefrontCfg, bizName, settings, menuUrl]);

  useEffect(() => {
    setCustomMessage(null);
    setEditingMsg(false);
  }, [mode, open]);

  const messageText = customMessage !== null ? customMessage : baseMessageText;

  const registeredRecipients = useMemo<ShareRecipient[]>(() => {
    return users
      .filter((u) => (u.phone || '').replace(/\D/g, '').length >= 7)
      .sort((a, b) => a.name.localeCompare(b.name, 'he'))
      .map((u) => ({
        key: `reg-${u.id}`,
        name: u.name,
        phone: u.phone,
        source: 'registered',
      }));
  }, [users]);

  const orderedRecipients = useMemo<ShareRecipient[]>(() => {
    const userById = new Map(users.map((u) => [u.id, u]));
    const seen = new Map<string, ShareRecipient>();
    for (const o of orders) {
      if (o.order_type === 'charity' || o.status === 'cancelled' || o.status === 'deleted_by_vendor') continue;
      const u = o.user_id ? userById.get(o.user_id) : undefined;
      const phone = String(u?.phone || o.user_phone || '').trim();
      const digits = phone.replace(/\D/g, '');
      if (digits.length < 7) continue;
      const tail = digits.slice(-9);
      if (!seen.has(tail)) {
        seen.set(tail, {
          key: `ord-${tail}`,
          name: o.recipient_name || u?.name || phone,
          phone,
          source: 'ordered',
        });
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  }, [orders, users]);

  const visibleList = sourceTab === 'registered' ? registeredRecipients : orderedRecipients;

  const selectedQueue = useMemo(() => {
    const all = [...registeredRecipients, ...orderedRecipients];
    const seenPhone = new Set<string>();
    const queue: ShareRecipient[] = [];
    for (const r of all) {
      if (!selectedKeys[r.key]) continue;
      const tail = r.phone.replace(/\D/g, '').slice(-9);
      if (seenPhone.has(tail)) continue;
      seenPhone.add(tail);
      queue.push(r);
    }
    return queue;
  }, [registeredRecipients, orderedRecipients, selectedKeys]);

  const nextUnsent = useMemo(
    () => selectedQueue.find((r) => !sentKeys[r.key]) || null,
    [selectedQueue, sentKeys]
  );

  const sendToRecipient = (r: ShareRecipient) => {
    const url = buildWhatsAppShareUrl(messageText, r.phone);
    window.open(url, '_blank', 'noopener,noreferrer');
    setSentKeys((prev) => ({ ...prev, [r.key]: true }));
    if (mode === 'handoff') {
      markHandoffSent(r.phone, r.name);
    }
  };

  const toggleAllVisible = () => {
    const allSelected = visibleList.length > 0 && visibleList.every((r) => selectedKeys[r.key]);
    const next = { ...selectedKeys };
    for (const r of visibleList) {
      next[r.key] = !allSelected;
    }
    setSelectedKeys(next);
  };

  const [linkCopied, setLinkCopied] = useState(false);
  const copyMenuLink = async () => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(menuUrl);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = menuUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="שתף לוואטסאפ"
      subtitle="שליחת מחירון מעוצב או קישור להזמנה — בודד או בתור ללקוחות נבחרים"
      maxWidthClass="md:max-w-xl"
    >
      <div className="space-y-4">
        <button
          type="button"
          onClick={copyMenuLink}
          className={`w-full px-3 py-2.5 rounded-2xl border text-xs font-extrabold inline-flex items-center justify-center gap-1.5 ${
            linkCopied ? 'bg-emerald-50 border-emerald-300 text-emerald-800' : 'bg-white border-[#E8D5BE] text-slate-800 hover:bg-[#FAF6F0]'
          }`}
        >
          {linkCopied ? <Check className="w-4 h-4" /> : <Link2 className="w-4 h-4" />}
          <span>{linkCopied ? 'הקישור הועתק ✓' : 'העתק קישור להזמנה'}</span>
        </button>
        {/* בחירת סוג ההודעה */}
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE]">
          <button
            type="button"
            onClick={() => setMode('menu')}
            className={`py-2 px-2 rounded-xl text-[11px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors ${
              mode === 'menu' ? 'bg-[#C85A17] text-white' : 'text-slate-700 hover:bg-white'
            }`}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span>מחירון מעוצב</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('link')}
            className={`py-2 px-2 rounded-xl text-[11px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors ${
              mode === 'link' ? 'bg-[#1E242B] text-white' : 'text-slate-700 hover:bg-white'
            }`}
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>קישור להזמנה</span>
          </button>
          <button
            type="button"
            onClick={() => setMode('handoff')}
            className={`py-2 px-2 rounded-xl text-[11px] font-extrabold inline-flex items-center justify-center gap-1 transition-colors ${
              mode === 'handoff' ? 'bg-emerald-700 text-white' : 'text-emerald-900 hover:bg-white'
            }`}
          >
            <Send className="w-3.5 h-3.5 shrink-0" />
            <span>מעבר לאליה</span>
          </button>
        </div>

        {mode === 'handoff' && onOpenHandoff && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
            <span className="font-bold text-emerald-950">לניהול מעקב ״עודכן / טרם עודכן״ וייבוא טלפונים:</span>
            <button
              type="button"
              onClick={onOpenHandoff}
              className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-extrabold shrink-0"
            >
              פתח מסך מעבר לאליה
            </button>
          </div>
        )}

        {/* כפתור עריכה מהירה להודעה שנשלחת */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setEditingMsg((v) => !v)}
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-extrabold inline-flex items-center gap-1 transition-colors ${
                editingMsg
                  ? 'border-[#C85A17] bg-[#C85A17] text-white'
                  : 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100'
              }`}
            >
              <Edit3 className="w-3 h-3" />
              <span>{editingMsg ? 'סגור עריכת הודעה' : 'ערוך הודעה לפני שליחה'}</span>
            </button>
            {customMessage !== null && (
              <button
                type="button"
                onClick={() => setCustomMessage(null)}
                className="text-[11px] font-bold text-slate-500 hover:text-slate-800"
              >
                אפס לנוסח ברירת מחדל
              </button>
            )}
          </div>
          {editingMsg && (
            <textarea
              rows={6}
              value={messageText}
              onChange={(e) => setCustomMessage(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-amber-50/40 text-xs font-semibold leading-relaxed"
            />
          )}
        </div>

        {/* שליחה מהירה למספר טלפון ידני או שיתוף כללי */}
        <div className="p-3 rounded-2xl bg-white border border-[#E8D5BE] space-y-2">
          <label className="block text-xs font-extrabold text-slate-700">
            הזנת מספר טלפון ידני (או שיתוף חופשי)
          </label>
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Phone className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="tel"
                inputMode="tel"
                dir="ltr"
                value={manualPhone}
                onChange={(e) => setManualPhone(e.target.value)}
                placeholder="050-0000000"
                className="w-full pr-9 pl-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs font-bold tabular-nums"
              />
            </div>
            <button
              type="button"
              onClick={() => {
                const url = buildWhatsAppShareUrl(messageText, manualPhone.trim() || undefined);
                window.open(url, '_blank', 'noopener,noreferrer');
                if (mode === 'handoff' && manualPhone.trim()) {
                  markHandoffSent(manualPhone.trim());
                }
              }}
              className="px-4 py-2 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white text-xs font-extrabold inline-flex items-center gap-1.5 shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{manualPhone.trim() ? 'שלח למספר' : 'פתח וואטסאפ'}</span>
            </button>
          </div>
        </div>

        {/* בחירת לקוחות לתור שליחה */}
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
          <div className="p-2.5 bg-[#FAF6F0] border-b border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex p-0.5 rounded-xl bg-white border border-[#E8D5BE] text-[11px] font-extrabold">
              <button
                type="button"
                onClick={() => setSourceTab('registered')}
                className={`px-2.5 py-1 rounded-lg ${
                  sourceTab === 'registered' ? 'bg-[#1E242B] text-white' : 'text-slate-600'
                }`}
              >
                לקוחות קבועים רשומים ({registeredRecipients.length})
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('ordered')}
                className={`px-2.5 py-1 rounded-lg ${
                  sourceTab === 'ordered' ? 'bg-[#1E242B] text-white' : 'text-slate-600'
                }`}
              >
                לקוחות שביצעו הזמנה ({orderedRecipients.length})
              </button>
            </div>

            {visibleList.length > 0 && (
              <button
                type="button"
                onClick={toggleAllVisible}
                className="text-[11px] font-extrabold text-[#C85A17] hover:underline"
              >
                {visibleList.every((r) => selectedKeys[r.key]) ? 'בטל בחירה' : 'בחר הכל'}
              </button>
            )}
          </div>

          {loading ? (
            <div className="p-6 text-center text-xs text-slate-400">טוען רשימת לקוחות...</div>
          ) : visibleList.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              אין לקוחות עם מספר טלפון בקבוצה זו.
            </div>
          ) : (
            <div className="max-h-48 overflow-y-auto divide-y divide-[#F1E6D8]">
              {visibleList.map((r) => {
                const checked = Boolean(selectedKeys[r.key]);
                const sent = Boolean(sentKeys[r.key]);
                return (
                  <label
                    key={r.key}
                    className={`px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer ${
                      sent ? 'bg-emerald-50/70' : checked ? 'bg-[#FFF7ED]/70' : 'hover:bg-[#FAF6F0]'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedKeys((prev) => ({ ...prev, [r.key]: e.target.checked }))
                        }
                        className="w-4 h-4 rounded accent-[#C85A17]"
                      />
                      <span className="font-bold text-slate-900 truncate">{r.name}</span>
                      <span className="text-[11px] text-slate-500 tabular-nums" dir="ltr">
                        {r.phone}
                      </span>
                    </div>
                    {sent ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold shrink-0">
                        <Check className="w-3 h-3" />
                        <span>נשלח</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          sendToRecipient(r);
                        }}
                        className="px-2 py-1 rounded-lg bg-[#25D366]/15 hover:bg-[#25D366]/25 text-emerald-900 text-[10px] font-extrabold shrink-0"
                      >
                        שלח
                      </button>
                    )}
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* תור שליחה מרוכז */}
        {selectedQueue.length > 0 && (
          <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-extrabold text-emerald-950 flex items-center gap-1.5 tabular-nums">
              <Users className="w-4 h-4 text-emerald-700" />
              <span>
                תור שליחה: {selectedQueue.filter((r) => sentKeys[r.key]).length} / {selectedQueue.length} נשלחו
              </span>
            </div>
            {nextUnsent ? (
              <button
                type="button"
                onClick={() => sendToRecipient(nextUnsent)}
                className="px-3.5 py-2 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white text-xs font-extrabold inline-flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>שלח להבא בתור: {nextUnsent.name}</span>
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-extrabold text-emerald-800">
                <CheckCheck className="w-4 h-4" />
                <span>כל הנמענים נשלחו ✓</span>
              </span>
            )}
          </div>
        )}

        {/* תצוגה מקדימה של ההודעה */}
        <div className="p-3 rounded-2xl bg-[#FDFBF7] border border-[#E8D5BE] space-y-1">
          <div className="text-[11px] font-extrabold text-slate-500">תצוגה מקדימה של ההודעה:</div>
          <pre className="whitespace-pre-wrap font-sans text-xs text-slate-700 max-h-36 overflow-y-auto leading-relaxed">
            {messageText}
          </pre>
        </div>
      </div>
    </BottomSheet>
  );
}
