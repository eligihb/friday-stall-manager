import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  Plus,
  Edit3,
  Trash2,
  Phone,
  AlertTriangle,
  CreditCard,
  ShoppingBag,
  Tag,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { TableExportActions } from './TableExportActions';
import { formatFridayLabel, formatHebrewDate, formatILS, PAYMENT_METHOD_LABELS, ROLE_LABELS } from '../lib/format';
import { filterUsersByNameOrPhone } from '../lib/whatsappParser';
import { loadStallOpsState } from '../lib/stallOpsStore';
import { BottomSheet } from './BottomSheet';
import { QuickAdminOrderModal } from './QuickAdminOrderModal';
import type { AdminProduct, Order, PaymentMethod, SubsidizedEntity, SubsidizedOverviewResponse, User, UserRole } from '../types';

interface UsersDirectoryViewProps {
  /** אופציונלי: הצגת כותרת עמוד מלאה (כשמוצג כטאב עצמאי) */
  showHeader?: boolean;
}

export function UsersDirectoryView({ showHeader = false }: UsersDirectoryViewProps) {
  const [users, setUsers] = useState<User[]>([]);
  const [subsidizedEntities, setSubsidizedEntities] = useState<SubsidizedEntity[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'customer' | 'supplier' | 'subsidized' | 'bakery'>('all');

  // חלונית פרטי משתמש / גוף
  const [detailUser, setDetailUser] = useState<User | null>(null);
  const [detailEntity, setDetailEntity] = useState<SubsidizedEntity | null>(null);
  const [detailBakeryOpen, setDetailBakeryOpen] = useState(false);

  // חלונית יצירה / עריכה
  const [formOpen, setFormOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [showCustomPrices, setShowCustomPrices] = useState(false);
  const [savingUser, setSavingUser] = useState(false);
  const [form, setForm] = useState({
    name: '',
    phone: '',
    role: 'customer' as UserRole,
    balance: '0',
    discount_percent: '0',
    fixed_discount: '0',
    discount_note: '',
    notes: '',
    custom_prices: {} as Record<number, string>,
  });

  // מודאל מחיקה
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const [deleting, setDeleting] = useState(false);

  // מודאל רישום תשלום
  const [payUser, setPayUser] = useState<User | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('paybox');
  const [payNotes, setPayNotes] = useState('');

  // מודאל הזמנה מהירה
  const [quickOrderOpen, setQuickOrderOpen] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3200);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, oRes, pRes, subRes] = await Promise.all([
        apiFetch<{ users: User[] }>('/api/users'),
        apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
        apiFetch<SubsidizedOverviewResponse>('/api/subsidized').catch(() => ({ entities: [] as SubsidizedEntity[], payments: [], totals: { total_cost: 0, total_paid: 0, net_subsidy_expense: 0, total_units: 0 } })),
      ]);
      setUsers(uRes.users.filter((u) => u.role !== 'admin' && u.role !== 'staff'));
      setSubsidizedEntities(subRes.entities || []);
      setOrders(oRes.orders || []);
      setProducts((pRes.products || []).filter((p) => p.is_active));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת רשימת המשתמשים');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const bakeryContact = useMemo(() => loadStallOpsState().suppliers.bakery, [loading]);

  const filteredUsers = useMemo(() => {
    if (roleFilter === 'subsidized' || roleFilter === 'bakery') return [];
    let base = users;
    if (roleFilter === 'customer' || roleFilter === 'supplier') {
      base = base.filter((u) => u.role === roleFilter);
    }
    if (search.trim()) {
      base = filterUsersByNameOrPhone(search, base);
    }
    return [...base].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  }, [users, roleFilter, search]);

  const filteredSubsidized = useMemo(() => {
    if (roleFilter !== 'all' && roleFilter !== 'subsidized') return [];
    const q = search.trim().toLowerCase();
    return subsidizedEntities
      .filter((e) => !q || e.name.toLowerCase().includes(q) || (e.phone || '').includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'he'));
  }, [subsidizedEntities, roleFilter, search]);

  const showBakeryRow = useMemo(() => {
    if (roleFilter !== 'all' && roleFilter !== 'bakery') return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return bakeryContact.name.toLowerCase().includes(q) || 'מאפייה'.includes(q) || (bakeryContact.phone || '').includes(q);
  }, [roleFilter, search, bakeryContact]);

  const counts = useMemo(() => {
    const customers = users.filter((u) => u.role === 'customer').length;
    const suppliers = users.filter((u) => u.role === 'supplier').length;
    const subsidized = subsidizedEntities.length;
    return { all: users.length + subsidized + 1, customers, suppliers, subsidized, bakery: 1 };
  }, [users, subsidizedEntities]);

  const getUserOrders = useCallback(
    (uid: number) =>
      orders
        .filter((o) => String(o.user_id) === String(uid))
        .sort((a, b) => (b.friday_date || '').localeCompare(a.friday_date || '') || b.id - a.id),
    [orders]
  );

  const openCreate = () => {
    setEditingUser(null);
    setShowCustomPrices(false);
    setForm({
      name: '',
      phone: '',
      role: roleFilter === 'supplier' ? 'supplier' : 'customer',
      balance: '0',
      discount_percent: '0',
      fixed_discount: '0',
      discount_note: '',
      notes: '',
      custom_prices: {},
    });
    setFormOpen(true);
  };

  const openEdit = (u: User) => {
    setEditingUser(u);
    const cp: Record<number, string> = {};
    if (u.custom_prices) {
      for (const [k, v] of Object.entries(u.custom_prices)) {
        cp[Number(k)] = String(v);
      }
    }
    setShowCustomPrices(Object.keys(cp).length > 0);
    setForm({
      name: u.name,
      phone: u.phone || '',
      role: u.role === 'supplier' ? 'supplier' : 'customer',
      balance: String(u.balance ?? 0),
      discount_percent: String(u.discount_percent ?? 0),
      fixed_discount: String(u.fixed_discount ?? 0),
      discount_note: u.discount_note || '',
      notes: u.notes || '',
      custom_prices: cp,
    });
    setFormOpen(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setError('יש להזין שם מלא');
      return;
    }
    setSavingUser(true);
    setError('');
    const parsedCustomPrices: Record<number, number> = {};
    for (const [pid, val] of Object.entries(form.custom_prices)) {
      if (val.trim() !== '' && !Number.isNaN(Number(val)) && Number(val) >= 0) {
        parsedCustomPrices[Number(pid)] = Number(val);
      }
    }
    try {
      if (editingUser) {
        await apiFetch(`/api/users/${editingUser.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: form.name.trim(),
            phone: form.phone.trim(),
            role: form.role,
            balance: Number(form.balance) || 0,
            discount_percent: Math.max(0, Math.min(100, Number(form.discount_percent) || 0)),
            fixed_discount: Math.max(0, Number(form.fixed_discount) || 0),
            discount_note: form.discount_note.trim(),
            custom_prices: parsedCustomPrices,
            notes: form.notes.trim(),
          }),
        });
        showToast('✓ פרטי המשתמש עודכנו');
      } else {
        await apiFetch('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            name: form.name.trim(),
            phone: form.phone.trim(),
            role: form.role,
            balance: Number(form.balance) || 0,
            discount_percent: Math.max(0, Math.min(100, Number(form.discount_percent) || 0)),
            fixed_discount: Math.max(0, Number(form.fixed_discount) || 0),
            discount_note: form.discount_note.trim(),
            custom_prices: parsedCustomPrices,
            notes: form.notes.trim(),
          }),
        });
        showToast('✓ המשתמש נוסף בהצלחה');
      }
      setFormOpen(false);
      await loadData();
      if (detailUser && editingUser && String(detailUser.id) === String(editingUser.id)) {
        setDetailUser(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת המשתמש');
    } finally {
      setSavingUser(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const prevUsers = users;
    setDeleting(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (target.name) qs.set('name', target.name);
      if (target.phone) qs.set('phone', target.phone);
      await apiFetch(`/api/users/${encodeURIComponent(String(target.id))}?${qs.toString()}`, {
        method: 'DELETE',
      });
      setUsers((prev) => prev.filter((x) => String(x.id) !== String(target.id)));
      setDeleteTarget(null);
      if (detailUser && String(detailUser.id) === String(target.id)) {
        setDetailUser(null);
      }
      await loadData();
      showToast(`✓ "${target.name}" נמחק וסונכרן לענן`);
    } catch (err) {
      setUsers(prevUsers);
      setDeleteTarget(null);
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת המשתמש בענן');
    } finally {
      setDeleting(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payUser) return;
    setError('');
    try {
      await apiFetch(`/api/users/${payUser.id}/payment`, {
        method: 'POST',
        body: JSON.stringify({
          amount: Number(payAmount),
          payment_method: payMethod,
          notes: payNotes.trim(),
        }),
      });
      setPayUser(null);
      await loadData();
      setDetailUser(null);
      showToast('✓ התשלום נרשם');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה ברישום התשלום');
    }
  };

  const deleteImpact = useMemo(() => {
    if (!deleteTarget) return { openDebt: 0, activeCount: 0 };
    const uOrders = getUserOrders(deleteTarget.id);
    const activeOrders = uOrders.filter(
      (o) =>
        o.status === 'pending' ||
        o.status === 'awaiting_approval' ||
        o.status === 'received' ||
        o.status === 'ready'
    );
    const unpaidFromOrders = uOrders
      .filter((o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor' && o.order_type !== 'charity')
      .reduce((s, o) => s + Math.max(0, (Number(o.total_amount) || 0) - (Number(o.paid_amount) || 0)), 0);
    const openDebt = Math.max(
      deleteTarget.balance < 0 ? Math.abs(deleteTarget.balance) : 0,
      Math.round(unpaidFromOrders * 100) / 100
    );
    return { openDebt, activeCount: activeOrders.length };
  }, [deleteTarget, getUserOrders]);

  const detailOrders = useMemo(
    () => (detailUser ? getUserOrders(detailUser.id) : []),
    [detailUser, getUserOrders]
  );

  const detailStats = useMemo(() => {
    const active = detailOrders.filter(
      (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const totalUnits = active.reduce(
      (s, o) => s + (o.items || []).reduce((is, it) => is + (Number(it.quantity) || 0), 0),
      0
    );
    const totalMoney =
      Math.round(active.reduce((s, o) => s + (Number(o.total_amount) || 0), 0) * 100) / 100;
    return { orderCount: active.length, totalUnits, totalMoney };
  }, [detailOrders]);

  return (
    <div className="space-y-3">
      {showHeader && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-extrabold text-slate-900">לקוחות וספקים</h2>
          <div className="flex items-center gap-2 flex-wrap">
            <TableExportActions
              compact
              onExportExcel={() =>
                downloadCsv(
                  `לקוחות-וספקים-${new Date().toISOString().slice(0, 10)}.csv`,
                  ['שם', 'טלפון', 'סוג', 'יתרה', 'הערות'],
                  users.map((u) => [
                    u.name,
                    u.phone || '',
                    ROLE_LABELS[u.role] || u.role,
                    u.balance,
                    u.notes || '',
                  ])
                )
              }
            />
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>משתמש חדש</span>
            </button>
          </div>
        </div>
      )}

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

      {/* שורת חיפוש + מסננים מהירים + הוספה */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="חיפוש לפי שם או טלפון..."
            className="w-full pr-9 pl-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-sm focus:border-[#C85A17] focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2">
          <div className="inline-flex flex-wrap items-center bg-[#FAF6F0] p-1 rounded-xl border border-[#E8D5BE] gap-0.5">
            {(
              [
                ['all', `הכל (${counts.all})`],
                ['customer', `פרטיים (${counts.customers})`],
                ['supplier', `עסקים / גדולים (${counts.suppliers})`],
                ['subsidized', `מסובסדים (${counts.subsidized})`],
                ['bakery', 'המאפייה'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setRoleFilter(key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                  roleFilter === key
                    ? 'bg-[#1E242B] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {!showHeader && (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>חדש</span>
            </button>
          )}
        </div>
      </div>

      {/* ספר לקוחות וגופים — בתצוגת הרשימה שמות בלבד; לחיצה פותחת כרטיס מלא */}
      {loading ? (
        <div className="py-10 text-center text-xs text-slate-500">טוען ספר לקוחות...</div>
      ) : filteredUsers.length === 0 && filteredSubsidized.length === 0 && !showBakeryRow ? (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] py-8 px-4 text-center text-xs text-slate-500">
          לא נמצאו רשומות תואמות.
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
          {showBakeryRow && (
            <button
              type="button"
              onClick={() => setDetailBakeryOpen(true)}
              className="w-full px-4 py-3 text-right hover:bg-[#FFFBF5] transition-colors flex items-center justify-between gap-2"
            >
              <span className="font-bold text-sm text-slate-900 truncate">{bakeryContact.name}</span>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-950 shrink-0">
                מאפייה
              </span>
            </button>
          )}

          {filteredSubsidized.map((ent) => (
            <button
              key={`sub-${ent.id}`}
              type="button"
              onClick={() => setDetailEntity(ent)}
              className="w-full px-4 py-3 text-right hover:bg-[#FFFBF5] transition-colors flex items-center justify-between gap-2"
            >
              <span className="font-bold text-sm text-slate-900 truncate">{ent.name}</span>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-purple-100 text-purple-800 shrink-0">
                מסובסד / כולל
              </span>
            </button>
          ))}

          {filteredUsers.map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => setDetailUser(u)}
              className="w-full px-4 py-3 text-right hover:bg-[#FFFBF5] transition-colors flex items-center justify-between gap-2"
            >
              <span className="font-bold text-sm text-slate-900 truncate">{u.name}</span>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold shrink-0 ${
                  u.role === 'supplier'
                    ? 'bg-orange-100 text-[#8A330B]'
                    : 'bg-sky-50 text-sky-800 border border-sky-200/70'
                }`}
              >
                {u.role === 'supplier' ? 'עסקי / גדול' : 'פרטי'}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* חלונית פרטים והיסטוריית הזמנות בלחיצה על שורה */}
      <BottomSheet
        open={Boolean(detailUser)}
        onClose={() => setDetailUser(null)}
        title={detailUser ? detailUser.name : ''}
        subtitle={detailUser ? ROLE_LABELS[detailUser.role] : undefined}
        maxWidthClass="md:max-w-lg"
      >
        {detailUser && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
              <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
                <div className="text-slate-500">טלפון</div>
                <div className="font-bold text-slate-900 mt-0.5 tabular-nums" dir="ltr">
                  {detailUser.phone ? (
                    <a href={`tel:${detailUser.phone}`} className="inline-flex items-center gap-1 hover:text-[#C85A17]">
                      <Phone className="w-3 h-3" />
                      <span>{detailUser.phone}</span>
                    </a>
                  ) : (
                    <span className="text-slate-400">לא הוזן</span>
                  )}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] tabular-nums">
                <div className="text-slate-500">תאריך הצטרפות</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {detailUser.created_at ? formatHebrewDate(detailUser.created_at) : '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] tabular-nums">
                <div className="text-slate-500">יתרת חשבון</div>
                <div
                  className={`font-extrabold mt-0.5 ${
                    detailUser.balance < 0
                      ? 'text-red-700'
                      : detailUser.balance > 0
                      ? 'text-emerald-700'
                      : 'text-slate-800'
                  }`}
                >
                  {formatILS(detailUser.balance)}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-white border border-[#E8D5BE] tabular-nums">
                <div className="text-slate-500">כמות הזמנות</div>
                <div className="font-extrabold text-slate-900 mt-0.5">{detailStats.orderCount}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-white border border-[#E8D5BE] tabular-nums">
                <div className="text-slate-500">סה״כ מוצרים</div>
                <div className="font-extrabold text-slate-900 mt-0.5">{detailStats.totalUnits} יח׳</div>
              </div>
              <div className="p-2.5 rounded-xl bg-white border border-[#E8D5BE] tabular-nums">
                <div className="text-slate-500">סה״כ כסף</div>
                <div className="font-extrabold text-[#C85A17] mt-0.5">{formatILS(detailStats.totalMoney)}</div>
              </div>
            </div>

            {((detailUser.discount_percent ?? 0) > 0 ||
              (detailUser.fixed_discount ?? 0) > 0 ||
              Object.keys(detailUser.custom_prices || {}).length > 0 ||
              Boolean(detailUser.discount_note)) && (
              <div className="text-xs font-bold text-[#8A330B] bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 space-y-1">
                <div className="text-[11px] font-extrabold text-amber-900">
                  שכבת הנחת מנהל / סבסוד קבוע (אישי בלבד — לא משנה מחירון)
                </div>
                <div className="flex flex-wrap gap-2">
                  {(detailUser.discount_percent ?? 0) > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-white border border-amber-200">
                      הנחה קבועה: {detailUser.discount_percent}%
                    </span>
                  )}
                  {(detailUser.fixed_discount ?? 0) > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-white border border-amber-200">
                      הנחה קבועה: {formatILS(detailUser.fixed_discount || 0)}
                    </span>
                  )}
                  {Object.keys(detailUser.custom_prices || {}).length > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-white border border-amber-200">
                      מחירים מותאמים ל-{Object.keys(detailUser.custom_prices || {}).length} מוצרים
                    </span>
                  )}
                </div>
                {detailUser.discount_note && (
                  <div className="text-[11px] text-amber-800">{detailUser.discount_note}</div>
                )}
              </div>
            )}

            {detailUser.notes && (
              <div className="text-xs text-slate-600 bg-[#FDFBF7] border border-[#EFE4D6] rounded-xl px-3 py-2">
                {detailUser.notes}
              </div>
            )}

            {/* פעולות מהירות */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDetailUser(null);
                  setQuickOrderOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>הזמנה חדשה</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = detailUser;
                  setDetailUser(null);
                  openEdit(target);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] text-slate-800 text-xs font-bold"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>עריכה</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPayUser(detailUser);
                  setPayAmount(detailUser.balance < 0 ? String(Math.abs(detailUser.balance)) : '');
                  setPayMethod('paybox');
                  setPayNotes('');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold"
              >
                <CreditCard className="w-3.5 h-3.5" />
                <span>רישום תשלום</span>
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(detailUser)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>מחיקה</span>
              </button>
            </div>

            {/* היסטוריית הזמנות קומפקטית */}
            <div className="space-y-1.5">
              <div className="text-xs font-extrabold text-slate-700">
                היסטוריית הזמנות ({detailOrders.length})
              </div>
              {detailOrders.length === 0 ? (
                <div className="text-xs text-slate-400 py-3 text-center border border-[#EFE4D6] rounded-xl">
                  אין הזמנות רשומות.
                </div>
              ) : (
                <div className="border border-[#E8D5BE] rounded-xl divide-y divide-[#F1E6D8] max-h-56 overflow-y-auto">
                  {detailOrders.map((o) => (
                    <div
                      key={o.id}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs tabular-nums"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-slate-900">#{o.id}</span>
                        <span className="text-slate-500 mx-1.5">·</span>
                        <span className="text-slate-600">{formatFridayLabel(o.friday_date)}</span>
                      </div>
                      <div className="shrink-0 flex items-center gap-2">
                        <span className="font-extrabold text-slate-900">{formatILS(o.total_amount)}</span>
                        <span
                          className={
                            o.paid_amount >= o.total_amount && o.total_amount > 0
                              ? 'text-emerald-700 font-bold'
                              : 'text-slate-500'
                          }
                        >
                          (שולם {formatILS(o.paid_amount)})
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </BottomSheet>

      {/* מודאל יצירה / עריכת משתמש */}
      <BottomSheet
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editingUser ? `עריכת ${editingUser.name}` : 'משתמש חדש'}
        maxWidthClass="md:max-w-lg"
      >
        <form onSubmit={handleSaveUser} noValidate className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">שם מלא *</label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">טלפון (אופציונלי)</label>
              <input
                type="tel"
                inputMode="tel"
                dir="ltr"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="050-0000000"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">סוג</label>
              <select
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
              >
                <option value="customer">לקוח</option>
                <option value="supplier">ספק</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">יתרה (₪)</label>
              <input
                type="number"
                step="any"
                dir="ltr"
                value={form.balance}
                onChange={(e) => setForm({ ...form, balance: e.target.value })}
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
              />
            </div>
          </div>

          {/* שכבת הנחת מנהל / סבסוד קבוע — שמורה בכרטיס הלקוח בלבד */}
          <div className="p-3 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-2.5">
            <div>
              <div className="text-xs font-extrabold text-amber-950">
                שכבת הנחת מנהל / סבסוד קבוע
              </div>
              <div className="text-[11px] text-amber-800">
                נשמר בכרטיס הלקוח בלבד ומוחל אוטומטית בהזמנותיו — אינו משנה את המחירון הכללי.
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-amber-950 mb-1">הנחה באחוזים (%)</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="any"
                  dir="ltr"
                  value={form.discount_percent}
                  onChange={(e) => setForm({ ...form, discount_percent: e.target.value })}
                  className="w-full px-2.5 py-2 rounded-xl border border-amber-300 bg-white text-left text-sm font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-amber-950 mb-1">הנחה בסכום קבוע (₪)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  dir="ltr"
                  value={form.fixed_discount}
                  onChange={(e) => setForm({ ...form, fixed_discount: e.target.value })}
                  className="w-full px-2.5 py-2 rounded-xl border border-amber-300 bg-white text-left text-sm font-bold tabular-nums"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-amber-950 mb-1">הערת הנחה / סבסוד קבוע</label>
              <input
                type="text"
                value={form.discount_note}
                onChange={(e) => setForm({ ...form, discount_note: e.target.value })}
                placeholder="לדוגמה: לקוח קבוע / סבסוד משפחתי"
                className="w-full px-3 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-semibold"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">הערות כלליות</label>
            <input
              type="text"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
            />
          </div>

          {products.length > 0 && (
            <div className="border border-[#E8D5BE] rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowCustomPrices((v) => !v)}
                className="w-full px-3 py-2 bg-[#FAF6F0] flex items-center justify-between text-xs font-bold text-slate-700"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-[#C85A17]" />
                  <span>מחירים מותאמים אישית</span>
                </span>
                <span>{showCustomPrices ? 'הסתר' : 'פתח'}</span>
              </button>
              {showCustomPrices && (
                <div className="p-2.5 max-h-44 overflow-y-auto divide-y divide-[#F3E9DC]">
                  {products.map((p) => (
                    <div key={p.id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800 truncate">{p.name}</span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        dir="ltr"
                        placeholder={String(form.role === 'supplier' ? p.supplier_price : p.preorder_price)}
                        value={form.custom_prices[p.id] ?? ''}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            custom_prices: { ...form.custom_prices, [p.id]: e.target.value },
                          })
                        }
                        className="w-20 px-2 py-1 rounded-lg border border-[#E8D5BE] text-left tabular-nums font-bold"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-700"
            >
              ביטול
            </button>
            <button
              type="submit"
              disabled={savingUser}
              className="px-5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
            >
              {savingUser ? 'שומר...' : 'שמור'}
            </button>
          </div>
        </form>
      </BottomSheet>

      {/* מודאל אישור מחיקת משתמש */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !deleting && setDeleteTarget(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-2xl border border-red-200 shadow-card p-5 space-y-3 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-10 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <h3 className="text-base font-extrabold text-slate-900">
              האם למחוק את {deleteTarget.name}?
            </h3>
            {(deleteImpact.openDebt > 0 || deleteImpact.activeCount > 0) ? (
              <p className="text-xs text-red-700 font-bold bg-red-50 border border-red-200 rounded-xl p-2.5 leading-relaxed">
                זהירות: קיים חוב של {formatILS(deleteImpact.openDebt)} ו-{deleteImpact.activeCount} הזמנות פתוחות. המחיקה תסיר את המשתמש ונתוניו ותסנכרן לענן.
              </p>
            ) : (
              <p className="text-xs text-slate-600">
                המשתמש יוסר לצמיתות מהרשימה ומהענן.
              </p>
            )}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-extrabold text-xs"
              >
                {deleting ? 'מוחק...' : 'כן, מחק'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* מודאל רישום תשלום */}
      <BottomSheet
        open={Boolean(payUser)}
        onClose={() => setPayUser(null)}
        title={payUser ? `רישום תשלום — ${payUser.name}` : ''}
        maxWidthClass="md:max-w-sm"
      >
        {payUser && (
          <form onSubmit={handleRecordPayment} className="space-y-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">סכום (₪)</label>
              <input
                type="number"
                step="any"
                min="0.01"
                required
                dir="ltr"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] text-left tabular-nums font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">אמצעי תשלום</label>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE]"
              >
                {(['cash', 'paybox', 'transfer'] as const).map((pm) => (
                  <option key={pm} value={pm}>
                    {PAYMENT_METHOD_LABELS[pm]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">הערה</label>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPayUser(null)}
                className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold"
              >
                ביטול
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
              >
                רשום תשלום
              </button>
            </div>
          </form>
        )}
      </BottomSheet>

      <QuickAdminOrderModal
        open={quickOrderOpen}
        onClose={() => setQuickOrderOpen(false)}
        onOrderSaved={() => void loadData()}
      />

      {/* חלונית פרטי גוף מסובסד / כולל */}
      <BottomSheet
        open={Boolean(detailEntity)}
        onClose={() => setDetailEntity(null)}
        title={detailEntity ? detailEntity.name : ''}
        subtitle="גוף מסובסד / כולל"
        maxWidthClass="md:max-w-md"
      >
        {detailEntity && (
          <div className="space-y-3 text-xs tabular-nums">
            <div className="grid grid-cols-2 gap-2">
              <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
                <div className="text-slate-500">טלפון</div>
                <div className="font-bold text-slate-900 mt-0.5" dir="ltr">
                  {detailEntity.phone || 'לא הוזן'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
                <div className="text-slate-500">כמות הזמנות</div>
                <div className="font-extrabold text-slate-900 mt-0.5">{detailEntity.total_orders}</div>
              </div>
              <div className="p-2.5 rounded-xl bg-white border border-[#E8D5BE]">
                <div className="text-slate-500">סה״כ מוצרים</div>
                <div className="font-extrabold text-slate-900 mt-0.5">{detailEntity.total_units} יח׳</div>
              </div>
              <div className="p-2.5 rounded-xl bg-white border border-[#E8D5BE]">
                <div className="text-slate-500">סה״כ עלות / שולם</div>
                <div className="font-extrabold text-purple-800 mt-0.5">
                  {formatILS(detailEntity.total_cost)} / {formatILS(detailEntity.total_paid)}
                </div>
              </div>
            </div>
            {detailEntity.notes && (
              <div className="p-2.5 rounded-xl bg-[#FDFBF7] border border-[#EFE4D6] text-slate-700">
                {detailEntity.notes}
              </div>
            )}
          </div>
        )}
      </BottomSheet>

      {/* חלונית פרטי המאפייה */}
      <BottomSheet
        open={detailBakeryOpen}
        onClose={() => setDetailBakeryOpen(false)}
        title={bakeryContact.name}
        subtitle="ספק רכש — המאפייה"
        maxWidthClass="md:max-w-md"
      >
        <div className="space-y-2.5 text-xs">
          <div className="p-3 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
            <div className="text-slate-500">טלפון מאפייה</div>
            <div className="font-bold text-slate-900 mt-0.5 tabular-nums" dir="ltr">
              {bakeryContact.phone || 'לא הוזן'}
            </div>
          </div>
          {bakeryContact.notes && (
            <div className="p-3 rounded-xl bg-[#FDFBF7] border border-[#EFE4D6] text-slate-700">
              {bakeryContact.notes}
            </div>
          )}
        </div>
      </BottomSheet>
    </div>
  );
}
