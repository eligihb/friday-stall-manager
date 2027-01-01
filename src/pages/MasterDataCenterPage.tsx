import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Database,
  Lock,
  RefreshCw,
  Search,
  ExternalLink,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatILS } from '../lib/format';
import { fetchProofSignedUrl } from '../lib/publicEdgeApi';
import { loadMasterDataCenterSnapshot, type MdcSnapshot } from '../lib/masterDataService';

type BlockId =
  | 'customers'
  | 'orders'
  | 'ledger'
  | 'payments'
  | 'statuses'
  | 'products'
  | 'inventory'
  | 'cash'
  | 'profits'
  | 'settings'
  | 'proofs'
  | 'audit';

const BLOCKS: Array<{ id: BlockId; num: number; label: string }> = [
  { id: 'customers', num: 1, label: 'לקוחות ואנשי קשר' },
  { id: 'orders', num: 2, label: 'הזמנות' },
  { id: 'ledger', num: 3, label: 'כרטסת לקוחות' },
  { id: 'payments', num: 4, label: 'תשלומים ותקבולים' },
  { id: 'statuses', num: 5, label: 'סטטוסים' },
  { id: 'products', num: 6, label: 'מוצרים ומחירים' },
  { id: 'inventory', num: 7, label: 'מלאי' },
  { id: 'cash', num: 8, label: 'קופה וסגירות' },
  { id: 'profits', num: 9, label: 'רווחים ודוחות' },
  { id: 'settings', num: 10, label: 'הגדרות העסק' },
  { id: 'proofs', num: 11, label: 'אסמכתאות וקבצים' },
  { id: 'audit', num: 12, label: 'יומן פעולות' },
];

export function MasterDataCenterPage() {
  const { isSupabaseAdminAuthenticated } = useAuth();
  const [snapshot, setSnapshot] = useState<MdcSnapshot | null>(null);
  const [activeBlock, setActiveBlock] = useState<BlockId>('customers');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openingProofId, setOpeningProofId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await loadMasterDataCenterSnapshot();
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת מרכז הנתונים');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isSupabaseAdminAuthenticated) {
      void refresh();
    }
  }, [isSupabaseAdminAuthenticated, refresh]);

  const q = search.trim().toLowerCase();

  const blockCounts = useMemo(() => {
    if (!snapshot) return {} as Record<BlockId, number>;
    return {
      customers: snapshot.customers.length,
      orders: snapshot.orders.length,
      ledger: snapshot.ledger.length,
      payments: snapshot.payments.length,
      statuses: snapshot.statuses.length,
      products: snapshot.products.length,
      inventory: snapshot.inventory.length,
      cash: snapshot.cashClosings.length,
      profits: snapshot.profits.length,
      settings: snapshot.settings.length,
      proofs: snapshot.proofs.length,
      audit: snapshot.auditLog.length,
    };
  }, [snapshot]);

  const handleOpenProofSignedUrl = async (proofId: string) => {
    setOpeningProofId(proofId);
    setError('');
    try {
      const signed = await fetchProofSignedUrl(proofId, true);
      if (signed?.signedUrl) {
        window.open(signed.signedUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'לא ניתן לפתוח את האסמכתא');
    } finally {
      setOpeningProofId(null);
    }
  };

  if (!isSupabaseAdminAuthenticated) {
    return (
      <div className="p-6 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-sm font-bold flex items-center gap-2">
        <Lock className="w-5 h-5 shrink-0" />
        <span>גישה למרכז הנתונים מותרת למנהל מאומת ב-Supabase Auth בלבד.</span>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* כותרת עליונה + תגית READ-ONLY ומקור נתונים */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 shadow-soft flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#2B1B12] text-amber-100 flex items-center justify-center shrink-0">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg font-extrabold text-[#1E242B]">מרכז הנתונים — מקור האמת</h1>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-extrabold">
                <Lock className="w-3 h-3" />
                <span>READ-ONLY (צפייה ובקרה בלבד)</span>
              </span>
              {snapshot && (
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${
                    snapshot.source === 'supabase_mdc'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-amber-50 border-amber-300 text-amber-900'
                  }`}
                >
                  <ShieldCheck className="w-3 h-3" />
                  <span>
                    {snapshot.source === 'supabase_mdc'
                      ? 'מקור: טבלאות Supabase רלציוניות'
                      : 'תצוגת קריאה טרום-מיגרציה (ממתין לפריסת 20260510/11)'}
                  </span>
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              12 בלוקי בקרה לקריאה בלבד — ללא הוספה, עריכה או מחיקה. מזהי לקוח פנימיים מוצגים למנהל בלבד.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#FAF6F0] hover:bg-[#F3E9DC] border border-[#E8D5BE] text-xs font-extrabold text-[#2B1B12] disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>רענן נתונים</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ניווט בין 12 הבלוקים */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
        {BLOCKS.map((b) => {
          const isActive = activeBlock === b.id;
          return (
            <button
              key={b.id}
              type="button"
              onClick={() => setActiveBlock(b.id)}
              className={`px-3 py-2 rounded-xl border text-right transition-all flex items-center justify-between gap-2 ${
                isActive
                  ? 'bg-[#2B1B12] text-amber-50 border-[#2B1B12] shadow-sm'
                  : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
              }`}
            >
              <span className="text-xs font-extrabold truncate">
                {b.num}. {b.label}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold tabular-nums ${
                  isActive ? 'bg-white/15 text-amber-200' : 'bg-[#FAF6F0] text-slate-600'
                }`}
              >
                {blockCounts[b.id] ?? 0}
              </span>
            </button>
          );
        })}
      </div>

      {/* שדה חיפוש וסינון */}
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="חיפוש וסינון בבלוק הנוכחי (שם, מזהה, סטטוס, תאריך, הערה)..."
          className="w-full pr-9 pl-3 py-2.5 rounded-xl bg-white border border-[#E8D5BE] text-xs font-semibold focus:outline-none focus:border-[#C85A17]"
        />
      </div>

      {/* טבלת הבלוק הנבחר (READ-ONLY) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] shadow-soft overflow-x-auto">
        {loading && !snapshot ? (
          <div className="p-8 text-center text-xs font-bold text-slate-500">טוען נתוני מקור...</div>
        ) : !snapshot ? (
          <div className="p-8 text-center text-xs font-bold text-slate-500">אין נתונים להצגה.</div>
        ) : (
          <table className="w-full text-right text-xs border-collapse">
            {activeBlock === 'customers' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">מזהה פנימי</th>
                    <th className="p-2.5">מס׳ לקוח</th>
                    <th className="p-2.5">שם</th>
                    <th className="p-2.5">טלפון</th>
                    <th className="p-2.5">תפקיד</th>
                    <th className="p-2.5">סטטוס</th>
                    <th className="p-2.5">חובה</th>
                    <th className="p-2.5">זכות</th>
                    <th className="p-2.5">יתרה סופית</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.customers
                    .filter((c) => !q || `${c.internalId} ${c.customerNumber} ${c.name} ${c.phone} ${c.status}`.toLowerCase().includes(q))
                    .map((c) => (
                      <tr key={c.internalId} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-mono text-slate-500">{c.internalId}</td>
                        <td className="p-2.5 font-bold tabular-nums">#{c.customerNumber}</td>
                        <td className="p-2.5 font-extrabold text-slate-900">{c.name}</td>
                        <td className="p-2.5 tabular-nums" dir="ltr">{c.phone || '—'}</td>
                        <td className="p-2.5">{c.role}</td>
                        <td className="p-2.5">{c.status}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(c.totalDebits)}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(c.totalCredits)}</td>
                        <td className={`p-2.5 font-extrabold tabular-nums ${c.currentBalance < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                          {formatILS(c.currentBalance)}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'orders' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">הזמנה</th>
                    <th className="p-2.5">לקוח (מזהה)</th>
                    <th className="p-2.5">נוצרה</th>
                    <th className="p-2.5">אספקה / שבוע</th>
                    <th className="p-2.5">סטטוס</th>
                    <th className="p-2.5">תשלום</th>
                    <th className="p-2.5">סה״כ</th>
                    <th className="p-2.5">שולם מאושר</th>
                    <th className="p-2.5">פריטים</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.orders
                    .filter((o) => !q || `${o.orderNumber} ${o.customerName} ${o.status} ${o.deliveryDate} ${o.itemsSummary}`.toLowerCase().includes(q))
                    .map((o) => (
                      <tr key={o.id} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-extrabold tabular-nums">#{o.orderNumber}</td>
                        <td className="p-2.5 font-bold">{o.customerName} <span className="text-slate-400">({o.customerId})</span></td>
                        <td className="p-2.5 tabular-nums text-slate-500">{o.createdAt.slice(0, 16)}</td>
                        <td className="p-2.5 tabular-nums">{o.deliveryDate}</td>
                        <td className="p-2.5 font-bold">{o.status}</td>
                        <td className="p-2.5">{o.paymentStatus}</td>
                        <td className="p-2.5 font-bold tabular-nums">{formatILS(o.totalAmount)}</td>
                        <td className="p-2.5 tabular-nums text-emerald-700">{formatILS(o.approvedPaid)}</td>
                        <td className="p-2.5 max-w-[240px] truncate text-slate-600">{o.itemsSummary || '—'}</td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'ledger' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">מזהה</th>
                    <th className="p-2.5">לקוח</th>
                    <th className="p-2.5">סוג תנועה</th>
                    <th className="p-2.5">חובה / זכות</th>
                    <th className="p-2.5">סכום</th>
                    <th className="p-2.5">הזמנה</th>
                    <th className="p-2.5">היפוך של</th>
                    <th className="p-2.5">אסמכתא / הערה</th>
                    <th className="p-2.5">תאריך</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.ledger
                    .filter((l) => !q || `${l.id} ${l.customerName} ${l.entryType} ${l.reference} ${l.occurredAt}`.toLowerCase().includes(q))
                    .map((l) => (
                      <tr key={l.id} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-mono">#{l.id}</td>
                        <td className="p-2.5 font-bold">{l.customerName}</td>
                        <td className="p-2.5">{l.entryType}</td>
                        <td className={`p-2.5 font-extrabold ${l.direction === 'credit' ? 'text-emerald-700' : 'text-red-700'}`}>
                          {l.direction === 'credit' ? 'זכות' : 'חובה'}
                        </td>
                        <td className="p-2.5 font-bold tabular-nums">{formatILS(l.amount)}</td>
                        <td className="p-2.5 tabular-nums">{l.orderId ? `#${l.orderId}` : '—'}</td>
                        <td className="p-2.5 tabular-nums">{l.reversalOfId ? `#${l.reversalOfId}` : '—'}</td>
                        <td className="p-2.5 text-slate-600">{l.reference || '—'}</td>
                        <td className="p-2.5 tabular-nums text-slate-500">{l.occurredAt.slice(0, 16)}</td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'payments' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">מזהה</th>
                    <th className="p-2.5">לקוח</th>
                    <th className="p-2.5">הזמנה</th>
                    <th className="p-2.5">סוג</th>
                    <th className="p-2.5">אמצעי תשלום</th>
                    <th className="p-2.5">סכום</th>
                    <th className="p-2.5">סטטוס</th>
                    <th className="p-2.5">תאריך</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.payments
                    .filter((p) => !q || `${p.id} ${p.customerName} ${p.method} ${p.status}`.toLowerCase().includes(q))
                    .map((p) => (
                      <tr key={p.id} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-mono">#{p.id}</td>
                        <td className="p-2.5 font-bold">{p.customerName}</td>
                        <td className="p-2.5 tabular-nums">{p.orderId ? `#${p.orderId}` : '—'}</td>
                        <td className="p-2.5">{p.isReversal ? 'היפוך' : p.kind}</td>
                        <td className="p-2.5">{p.method || '—'}</td>
                        <td className="p-2.5 font-bold tabular-nums">{formatILS(p.amount)}</td>
                        <td className="p-2.5">{p.status}</td>
                        <td className="p-2.5 tabular-nums text-slate-500">{p.occurredAt.slice(0, 16)}</td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'statuses' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">הזמנה</th>
                    <th className="p-2.5">לקוח</th>
                    <th className="p-2.5">סטטוס הזמנה</th>
                    <th className="p-2.5">סטטוס תשלום</th>
                    <th className="p-2.5">אישור מנהל</th>
                    <th className="p-2.5">ביטול</th>
                    <th className="p-2.5">עודכן</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.statuses
                    .filter((s) => !q || `${s.orderId} ${s.customerName} ${s.orderStatus} ${s.paymentStatus}`.toLowerCase().includes(q))
                    .map((s) => (
                      <tr key={s.orderId} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-extrabold tabular-nums">#{s.orderId}</td>
                        <td className="p-2.5 font-bold">{s.customerName}</td>
                        <td className="p-2.5">{s.orderStatus}</td>
                        <td className="p-2.5">{s.paymentStatus}</td>
                        <td className="p-2.5">{s.approvalState}</td>
                        <td className="p-2.5">{s.cancelState}</td>
                        <td className="p-2.5 tabular-nums text-slate-500">{s.updatedAt.slice(0, 16)}</td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'products' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">מזהה</th>
                    <th className="p-2.5">מוצר</th>
                    <th className="p-2.5">פורמט</th>
                    <th className="p-2.5">מחיר לקוח</th>
                    <th className="p-2.5">הזמנה מוקדמת</th>
                    <th className="p-2.5">מחיר ספק</th>
                    <th className="p-2.5">עלות</th>
                    <th className="p-2.5">פעיל</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.products
                    .filter((p) => !q || `${p.id} ${p.name} ${p.saleFormat}`.toLowerCase().includes(q))
                    .map((p) => (
                      <tr key={p.id} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-mono">#{p.id}</td>
                        <td className="p-2.5 font-extrabold">{p.name}</td>
                        <td className="p-2.5">{p.saleFormat}</td>
                        <td className="p-2.5 font-bold tabular-nums">{formatILS(p.customerPrice)}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(p.preorderPrice)}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(p.supplierPrice)}</td>
                        <td className="p-2.5 tabular-nums text-slate-500">{formatILS(p.costPrice)}</td>
                        <td className="p-2.5">{p.isActive ? 'פעיל' : 'כבוי'}</td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'inventory' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">שבוע</th>
                    <th className="p-2.5">מוצר</th>
                    <th className="p-2.5">פתיחה</th>
                    <th className="p-2.5">כניסות</th>
                    <th className="p-2.5">יציאות</th>
                    <th className="p-2.5">יתרת סגירה</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.inventory.length === 0 ? (
                    <tr><td colSpan={6} className="p-6 text-center text-slate-500">אין Snapshots מלאי רלציוניים עדיין (יאוכלס לאחר הרצת 20260510 + Backfill B3).</td></tr>
                  ) : (
                    snapshot.inventory.map((inv, idx) => (
                      <tr key={`${inv.weekDate}_${inv.productId}_${idx}`} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 tabular-nums">{inv.weekDate}</td>
                        <td className="p-2.5 font-bold">{inv.productName}</td>
                        <td className="p-2.5 tabular-nums">{inv.openingQty}</td>
                        <td className="p-2.5 tabular-nums">{inv.inQty}</td>
                        <td className="p-2.5 tabular-nums">{inv.outQty}</td>
                        <td className="p-2.5 font-extrabold tabular-nums">{inv.closingQty}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </>
            )}

            {activeBlock === 'cash' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">שבוע</th>
                    <th className="p-2.5">פתיחה</th>
                    <th className="p-2.5">צפוי</th>
                    <th className="p-2.5">נספר</th>
                    <th className="p-2.5">הפרש</th>
                    <th className="p-2.5">נסגר ב-</th>
                    <th className="p-2.5">הערות</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.cashClosings.length === 0 ? (
                    <tr><td colSpan={7} className="p-6 text-center text-slate-500">אין רשומות סגירת קופה רלציוניות עדיין (יאוכלס לאחר הרצת 20260510 + Backfill B3).</td></tr>
                  ) : (
                    snapshot.cashClosings.map((c, idx) => (
                      <tr key={`${c.weekDate}_${idx}`} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 tabular-nums">{c.weekDate}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(c.openingCash)}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(c.expectedCash)}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(c.countedCash)}</td>
                        <td className={`p-2.5 font-bold tabular-nums ${c.variance !== 0 ? 'text-amber-700' : 'text-emerald-700'}`}>{formatILS(c.variance)}</td>
                        <td className="p-2.5 tabular-nums text-slate-500">{c.closedAt.slice(0, 16)}</td>
                        <td className="p-2.5 text-slate-600">{c.notes || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </>
            )}

            {activeBlock === 'profits' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">שבוע (שישי)</th>
                    <th className="p-2.5">הכנסות</th>
                    <th className="p-2.5">עלויות מכר</th>
                    <th className="p-2.5">הוצאות</th>
                    <th className="p-2.5">רווח גולמי</th>
                    <th className="p-2.5">רווח נקי</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.profits
                    .filter((pr) => !q || pr.weekDate.toLowerCase().includes(q))
                    .map((pr) => (
                      <tr key={pr.weekDate} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-extrabold tabular-nums">{pr.weekDate}</td>
                        <td className="p-2.5 font-bold tabular-nums">{formatILS(pr.revenue)}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(pr.cogs)}</td>
                        <td className="p-2.5 tabular-nums">{formatILS(pr.expenses)}</td>
                        <td className="p-2.5 font-bold tabular-nums text-emerald-700">{formatILS(pr.grossProfit)}</td>
                        <td className="p-2.5 font-extrabold tabular-nums text-[#C85A17]">{formatILS(pr.netProfit)}</td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'settings' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">תחום הגדרות</th>
                    <th className="p-2.5">גרסה</th>
                    <th className="p-2.5">פירוט</th>
                    <th className="p-2.5">עודכן</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.settings.map((s, idx) => (
                    <tr key={`${s.scope}_${s.version}_${idx}`} className="hover:bg-[#FAF6F0]/60">
                      <td className="p-2.5 font-extrabold">{s.scope}</td>
                      <td className="p-2.5 tabular-nums">v{s.version}</td>
                      <td className="p-2.5 text-slate-600">{s.summary}</td>
                      <td className="p-2.5 tabular-nums text-slate-500">{s.updatedAt.slice(0, 16)}</td>
                    </tr>
                  ))}
                </tbody>
              </>
            )}

            {activeBlock === 'proofs' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">מזהה אסמכתא</th>
                    <th className="p-2.5">הזמנה</th>
                    <th className="p-2.5">לקוח</th>
                    <th className="p-2.5">סטטוס</th>
                    <th className="p-2.5">אחסון</th>
                    <th className="p-2.5">תאריך</th>
                    <th className="p-2.5">צפייה מאובטחת</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.proofs
                    .filter((pf) => !q || `${pf.id} ${pf.orderId} ${pf.customerName} ${pf.status}`.toLowerCase().includes(q))
                    .map((pf) => (
                      <tr key={pf.id} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 font-mono text-[11px]">{pf.id.slice(0, 16)}</td>
                        <td className="p-2.5 tabular-nums">{pf.orderId ? `#${pf.orderId}` : '—'}</td>
                        <td className="p-2.5 font-bold">{pf.customerName}</td>
                        <td className="p-2.5">{pf.status}</td>
                        <td className="p-2.5">{pf.storageKind === 'private_bucket' ? 'Private Bucket' : 'Legacy'}</td>
                        <td className="p-2.5 tabular-nums text-slate-500">{pf.uploadedAt.slice(0, 16)}</td>
                        <td className="p-2.5">
                          {pf.storageKind === 'private_bucket' && pf.status !== 'deleted_legacy' ? (
                            <button
                              type="button"
                              disabled={openingProofId === pf.id}
                              onClick={() => void handleOpenProofSignedUrl(pf.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-900 text-[11px] font-bold"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>{openingProofId === pf.id ? 'פותח...' : 'Signed URL'}</span>
                            </button>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}

            {activeBlock === 'audit' && (
              <>
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-600">
                  <tr>
                    <th className="p-2.5">תאריך ושעה</th>
                    <th className="p-2.5">מבצע</th>
                    <th className="p-2.5">פעולה</th>
                    <th className="p-2.5">ישות</th>
                    <th className="p-2.5">פרטים</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {snapshot.auditLog
                    .filter((a) => !q || `${a.actor} ${a.action} ${a.entity} ${a.details}`.toLowerCase().includes(q))
                    .map((a) => (
                      <tr key={a.id} className="hover:bg-[#FAF6F0]/60">
                        <td className="p-2.5 tabular-nums text-slate-500">{a.occurredAt.slice(0, 19)}</td>
                        <td className="p-2.5 font-bold">{a.actor}</td>
                        <td className="p-2.5">{a.action}</td>
                        <td className="p-2.5 font-mono text-[11px]">{a.entity || '—'}</td>
                        <td className="p-2.5 text-slate-600 max-w-[280px] truncate">{a.details || '—'}</td>
                      </tr>
                    ))}
                </tbody>
              </>
            )}
          </table>
        )}
      </div>
    </div>
  );
}
