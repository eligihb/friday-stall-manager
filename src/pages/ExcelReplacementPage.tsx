import React, { useState, useEffect, useMemo } from 'react';

type ProductRow = {
  id: string;
  name: string;
  cost: number;       // מחיר עלות (יאיר שרפי / מסובסד)
  supplier: number;   // מחיר לספק (נחמה)
  preorder: number;   // מחיר הזמנה מוקדמת
  regular: number;    // מחיר מכירה רגילה (מזדמן)
  qtyCost: string;
  qtySupplier: string;
  qtyPreorder: string;
  qtyRegular: string;
  qtyWaste: string;
};

type CashItem = {
  denom: number;
  label: string;
  qty: string;
};

type MoneyEntry = {
  id: string;
  desc: string;
  amount: string;
};

type WeekData = {
  date: string;
  label: string;
  products: ProductRow[];
  openCash: CashItem[];
  closeCash: CashItem[];
  receipts: MoneyEntry[];
  expenses: MoneyEntry[];
  payments: MoneyEntry[];
};

const STORAGE_KEY = 'friday_stall_manual_excel_v2';

const DENOMS: CashItem[] = [
  { denom: 200, label: 'שטר 200 ₪', qty: '' },
  { denom: 100, label: 'שטר 100 ₪', qty: '' },
  { denom: 50, label: 'שטר 50 ₪', qty: '' },
  { denom: 20, label: 'שטר 20 ₪', qty: '' },
  { denom: 10, label: 'מטבע 10 ₪', qty: '' },
  { denom: 5, label: 'מטבע 5 ₪', qty: '' },
  { denom: 2, label: 'מטבע 2 ₪', qty: '' },
  { denom: 1, label: 'מטבע 1 ₪', qty: '' },
  { denom: 0.5, label: 'מטבע 0.50 ₪', qty: '' },
];

const OLD_PRICE_LIST: Omit<
  ProductRow,
  'qtyCost' | 'qtySupplier' | 'qtyPreorder' | 'qtyRegular' | 'qtyWaste'
>[] = [
  { id: 'lachuch', name: 'לחוח', cost: 2.5, supplier: 3.7, preorder: 4.0, regular: 5.0 },
  { id: 'saluf', name: 'סאלוף', cost: 2.5, supplier: 3.7, preorder: 4.0, regular: 5.0 },
  { id: 'laffa', name: 'לאפה', cost: 2.5, supplier: 3.5, preorder: 4.0, regular: 5.0 },
  { id: 'kubaneh', name: 'קובנה', cost: 20.0, supplier: 29.0, preorder: 30.0, regular: 35.0 },
  { id: 'kubanit', name: 'כובנית', cost: 18.0, supplier: 28.0, preorder: 28.0, regular: 30.0 },
  { id: 'zalabia', name: 'זלביה', cost: 7.0, supplier: 9.5, preorder: 12.0, regular: 12.0 },
  { id: 'pita_zaatar_3', name: 'פיתה זעתר/שום שלישיה', cost: 6.6, supplier: 10.0, preorder: 12.0, regular: 12.0 },
  { id: 'pita_zaatar_1', name: 'פיתה זעתר/שום יחידה', cost: 2.2, supplier: 3.3, preorder: 5.0, regular: 5.0 },
  { id: 'pita_falafel', name: 'פיתות פלאפל (מארז 10)', cost: 10.0, supplier: 18.0, preorder: 18.0, regular: 18.0 },
  { id: 'jachnun_5', name: "ג'חנון מגש 5 יח'", cost: 25.0, supplier: 35.0, preorder: 40.0, regular: 40.0 },
  { id: 'jachnun_1', name: "ג'חנון יחידה", cost: 5.0, supplier: 7.0, preorder: 8.0, regular: 9.0 },
  { id: 'frena_s', name: 'פרנה קטנה', cost: 2.3, supplier: 4.0, preorder: 4.0, regular: 5.0 },
  { id: 'frena_l', name: 'פרנה גדולה', cost: 6.0, supplier: 9.0, preorder: 12.0, regular: 12.0 },
  { id: 'schug', name: 'סחוג ירוק / אדום', cost: 8.0, supplier: 15.0, preorder: 15.0, regular: 15.0 },
  { id: 'hilbeh_250', name: "חילבה 250 ג'", cost: 5.0, supplier: 12.0, preorder: 12.0, regular: 12.0 },
  { id: 'hilbeh_500', name: "חילבה 500 ג'", cost: 8.0, supplier: 20.0, preorder: 20.0, regular: 20.0 },
];

const createEmptyProducts = (baseList = OLD_PRICE_LIST): ProductRow[] =>
  baseList.map((p) => ({
    ...p,
    qtyCost: '',
    qtySupplier: '',
    qtyPreorder: '',
    qtyRegular: '',
    qtyWaste: '',
  }));

const createLastWeekProducts = (): ProductRow[] => {
  const map: Record<string, Partial<ProductRow>> = {
    lachuch: { qtySupplier: '120', qtyCost: '29' },
    saluf: { qtySupplier: '180', qtyCost: '37' },
    kubaneh: { qtySupplier: '5', qtyPreorder: '2' },
    zalabia: { qtyPreorder: '2' },
    pita_zaatar_1: { qtyCost: '2' },
    jachnun_1: { qtyPreorder: '19', qtyCost: '4' },
    frena_s: { qtyCost: '21' },
    frena_l: { qtySupplier: '2' },
    schug: { qtyPreorder: '8' },
    hilbeh_250: { qtyPreorder: '1' },
  };
  return OLD_PRICE_LIST.map((p) => ({
    ...p,
    qtyCost: map[p.id]?.qtyCost ?? '',
    qtySupplier: map[p.id]?.qtySupplier ?? '',
    qtyPreorder: map[p.id]?.qtyPreorder ?? '',
    qtyRegular: map[p.id]?.qtyRegular ?? '',
    qtyWaste: map[p.id]?.qtyWaste ?? '',
  }));
};

const INITIAL_WEEKS: Record<string, WeekData> = {
  '2026-12-18': {
    date: '2026-12-18',
    label: '18/12/2026 (מחירון ישן)',
    products: createLastWeekProducts(),
    openCash: [
      { denom: 200, label: 'שטר 200 ₪', qty: '' },
      { denom: 100, label: 'שטר 100 ₪', qty: '' },
      { denom: 50, label: 'שטר 50 ₪', qty: '' },
      { denom: 20, label: 'שטר 20 ₪', qty: '' },
      { denom: 10, label: 'מטבע 10 ₪', qty: '23' },
      { denom: 5, label: 'מטבע 5 ₪', qty: '22' },
      { denom: 2, label: 'מטבע 2 ₪', qty: '' },
      { denom: 1, label: 'מטבע 1 ₪', qty: '78' },
      { denom: 0.5, label: 'מטבע 0.50 ₪', qty: '28' },
    ],
    closeCash: [
      { denom: 200, label: 'שטר 200 ₪', qty: '5' },
      { denom: 100, label: 'שטר 100 ₪', qty: '' },
      { denom: 50, label: 'שטר 50 ₪', qty: '' },
      { denom: 20, label: 'שטר 20 ₪', qty: '' },
      { denom: 10, label: 'מטבע 10 ₪', qty: '23' },
      { denom: 5, label: 'מטבע 5 ₪', qty: '' },
      { denom: 2, label: 'מטבע 2 ₪', qty: '' },
      { denom: 1, label: 'מטבע 1 ₪', qty: '' },
      { denom: 0.5, label: 'מטבע 0.50 ₪', qty: '28' },
    ],
    receipts: [
      { id: 'r1', desc: 'נחמה גיאת (תשלום כולל)', amount: '1400' },
      { id: 'r2', desc: 'בר', amount: '806' },
      { id: 'r3', desc: 'ביט / פייבוקס', amount: '578' },
    ],
    expenses: [
      { id: 'e1', desc: 'הוצאה 1', amount: '25' },
      { id: 'e2', desc: 'הוצאה 2', amount: '15' },
      { id: 'e3', desc: 'הוצאה 3', amount: '133' },
      { id: 'e4', desc: 'הוצאה 4', amount: '24' },
      { id: 'e5', desc: 'הוצאה 5', amount: '40' },
      { id: 'e6', desc: 'הוצאה 6', amount: '25' },
      { id: 'e7', desc: 'הוצאה 7', amount: '20' },
      { id: 'e8', desc: 'הוצאה 8', amount: '27' },
      { id: 'e9', desc: 'הוצאה 9', amount: '34' },
      { id: 'e10', desc: 'הוצאה 10', amount: '35' },
    ],
    payments: [
      { id: 'p1', desc: 'תשלום למאפייה (אליאב)', amount: '570' },
      { id: 'p2', desc: 'פתיחת קופה (אליאב - כיס אישי)', amount: '423.60' },
    ],
  },
  '2026-12-25': {
    date: '2026-12-25',
    label: '25/12/2026 (מחירון חדש)',
    products: createEmptyProducts(OLD_PRICE_LIST),
    openCash: DENOMS.map((d) => ({ ...d })),
    closeCash: DENOMS.map((d) => ({ ...d })),
    receipts: [{ id: 'r1', desc: 'ביט / פייבוקס', amount: '' }],
    expenses: [{ id: 'e1', desc: 'עובד', amount: '' }],
    payments: [{ id: 'p1', desc: 'תשלום למאפייה', amount: '' }],
  },
};

const n = (v: string | number) => {
  const parsed = parseFloat(String(v));
  return isNaN(parsed) ? 0 : parsed;
};

export default function ExcelReplacementPage() {
  const [weeks, setWeeks] = useState<Record<string, WeekData>>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved);
    } catch {}
    return INITIAL_WEEKS;
  });

  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const keys = Object.keys(weeks).sort();
    return keys[keys.length - 1] || '2026-12-25';
  });

  const [newDateInput, setNewDateInput] = useState('');

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(weeks));
    } catch {}
  }, [weeks]);

  const current = weeks[selectedDate] || Object.values(weeks)[0];

  const updateCurrent = (updater: (w: WeekData) => WeekData) => {
    setWeeks((prev) => ({
      ...prev,
      [current.date]: updater(prev[current.date]),
    }));
  };

  const addNewWeek = () => {
    if (!newDateInput || weeks[newDateInput]) return;
    const baseProducts = current.products.map(
      ({ qtyCost, qtySupplier, qtyPreorder, qtyRegular, qtyWaste, ...rest }) => ({
        ...rest,
        qtyCost: '',
        qtySupplier: '',
        qtyPreorder: '',
        qtyRegular: '',
        qtyWaste: '',
      })
    );
    setWeeks((prev) => ({
      ...prev,
      [newDateInput]: {
        date: newDateInput,
        label: newDateInput.split('-').reverse().join('/'),
        products: baseProducts,
        openCash: DENOMS.map((d) => ({ ...d })),
        closeCash: DENOMS.map((d) => ({ ...d })),
        receipts: [{ id: String(Date.now()), desc: 'ביט / פייבוקס', amount: '' }],
        expenses: [{ id: String(Date.now() + 1), desc: 'עובד', amount: '' }],
        payments: [{ id: String(Date.now() + 2), desc: 'תשלום למאפייה', amount: '' }],
      },
    }));
    setSelectedDate(newDateInput);
    setNewDateInput('');
  };

  const updateProduct = (id: string, field: keyof ProductRow, value: string) => {
    updateCurrent((w) => ({
      ...w,
      products: w.products.map((p) => {
        if (p.id !== id) return p;
        if (
          field === 'cost' ||
          field === 'supplier' ||
          field === 'preorder' ||
          field === 'regular'
        ) {
          return { ...p, [field]: n(value) };
        }
        return { ...p, [field]: value };
      }),
    }));
  };

  const updateCash = (type: 'openCash' | 'closeCash', denom: number, qty: string) => {
    updateCurrent((w) => ({
      ...w,
      [type]: w[type].map((c) => (c.denom === denom ? { ...c, qty } : c)),
    }));
  };

  const addMoneyRow = (type: 'receipts' | 'expenses' | 'payments') => {
    updateCurrent((w) => ({
      ...w,
      [type]: [...w[type], { id: String(Date.now()), desc: '', amount: '' }],
    }));
  };

  const updateMoneyRow = (
    type: 'receipts' | 'expenses' | 'payments',
    id: string,
    field: 'desc' | 'amount',
    value: string
  ) => {
    updateCurrent((w) => ({
      ...w,
      [type]: w[type].map((r) => (r.id === id ? { ...r, [field]: value } : r)),
    }));
  };

  const removeMoneyRow = (type: 'receipts' | 'expenses' | 'payments', id: string) => {
    updateCurrent((w) => ({
      ...w,
      [type]: w[type].filter((r) => r.id !== id),
    }));
  };

  const totals = useMemo(() => {
    let totalCost = 0;
    let totalRevenue = 0;
    let totalWasteCost = 0;

    current.products.forEach((p) => {
      const qCost = n(p.qtyCost);
      const qSup = n(p.qtySupplier);
      const qPre = n(p.qtyPreorder);
      const qReg = n(p.qtyRegular);
      const qWaste = n(p.qtyWaste);

      const soldQty = qCost + qSup + qPre + qReg;
      totalCost += soldQty * p.cost;
      totalWasteCost += qWaste * p.cost;
      totalRevenue +=
        qCost * p.cost + qSup * p.supplier + qPre * p.preorder + qReg * p.regular;
    });

    const openTotal = current.openCash.reduce((sum, c) => sum + c.denom * n(c.qty), 0);
    const closeTotal = current.closeCash.reduce((sum, c) => sum + c.denom * n(c.qty), 0);
    const cashNet = closeTotal - openTotal;

    const totalReceipts = current.receipts.reduce((s, r) => s + n(r.amount), 0);
    const totalExpenses = current.expenses.reduce((s, e) => s + n(e.amount), 0);
    const totalPayments = current.payments.reduce((s, p) => s + n(p.amount), 0);

    const netProfit = totalRevenue - totalCost - totalWasteCost - totalExpenses;

    return {
      totalCost,
      totalRevenue,
      totalWasteCost,
      openTotal,
      closeTotal,
      cashNet,
      totalReceipts,
      totalExpenses,
      totalPayments,
      netProfit,
    };
  }, [current]);

  const exportCSV = () => {
    const header = [
      'מוצר',
      'מחיר עלות',
      'מחיר ספק',
      'מחיר מוקדמת',
      'מחיר רגילה',
      'כמות עלות',
      'כמות ספק',
      'כמות מוקדמת',
      'כמות רגילה',
      'כמות פחת',
    ];
    const rows = current.products.map((p) => [
      p.name,
      p.cost,
      p.supplier,
      p.preorder,
      p.regular,
      n(p.qtyCost),
      n(p.qtySupplier),
      n(p.qtyPreorder),
      n(p.qtyRegular),
      n(p.qtyWaste),
    ]);
    const csv = '\uFEFF' + [header, ...rows].map((r) => r.join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `friday-stall-${current.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      dir="rtl"
      className="max-w-5xl mx-auto p-3 sm:p-6 space-y-6 font-sans text-gray-800 bg-gray-50 min-h-screen"
    >
      {/* כותרת ובחירת שבוע */}
      <div className="bg-white rounded-xl shadow-sm p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border">
        <div>
          <h1 className="text-xl font-bold text-gray-900">גיליון ידני מבודד — דוכן שישי</h1>
          <p className="text-xs text-gray-500">
            לא משפיע על שאר האפליקציה • נשמר אוטומטית בדפדפן
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm bg-white font-medium"
          >
            {Object.values(weeks)
              .sort((a, b) => a.date.localeCompare(b.date))
              .map((w) => (
                <option key={w.date} value={w.date}>
                  {w.label}
                </option>
              ))}
          </select>
          <input
            type="date"
            value={newDateInput}
            onChange={(e) => setNewDateInput(e.target.value)}
            className="border rounded-lg px-2 py-2 text-sm"
          />
          <button
            onClick={addNewWeek}
            className="bg-blue-600 text-white text-sm px-3 py-2 rounded-lg hover:bg-blue-700"
          >
            + שבוע חדש
          </button>
          <button
            onClick={exportCSV}
            className="bg-emerald-600 text-white text-sm px-3 py-2 rounded-lg hover:bg-emerald-700"
          >
            ייצוא CSV
          </button>
        </div>
      </div>

      {/* כרטיסי סיכום עליונים */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl p-3 border shadow-sm">
          <div className="text-xs text-gray-500">סה"כ פדיון מהטבלה</div>
          <div className="text-lg font-bold text-blue-700">
            {totals.totalRevenue.toFixed(2)} ₪
          </div>
        </div>
        <div className="bg-white rounded-xl p-3 border shadow-sm">
          <div className="text-xs text-gray-500">עלות סחורה + פחת</div>
          <div className="text-lg font-bold text-orange-600">
            {(totals.totalCost + totals.totalWasteCost).toFixed(2)} ₪
          </div>
        </div>
        <div className="bg-white rounded-xl p-3 border shadow-sm">
          <div className="text-xs text-gray-500">מזומן נטו בקופה</div>
          <div className="text-lg font-bold text-gray-800">{totals.cashNet.toFixed(2)} ₪</div>
        </div>
        <div className="bg-white rounded-xl p-3 border shadow-sm">
          <div className="text-xs text-gray-500">רווח נקי משוער</div>
          <div
            className={`text-lg font-bold ${
              totals.netProfit >= 0 ? 'text-emerald-600' : 'text-red-600'
            }`}
          >
            {totals.netProfit.toFixed(2)} ₪
          </div>
        </div>
      </div>

      {/* טבלת מוצרים ומחירון לשבוע הנבחר */}
      <div className="bg-white rounded-xl shadow-sm border overflow-hidden">
        <div className="p-3 bg-gray-100 border-b flex justify-between items-center">
          <h2 className="font-bold text-sm">מחירון והזמנות — {current.label}</h2>
          <span className="text-xs text-gray-500">
            ניתן לערוך מחיר ישירות כאן בלי לשנות שבועות קודמים
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right border-collapse">
            <thead>
              <tr className="bg-gray-50 border-b text-gray-600">
                <th className="p-2 sticky right-0 bg-gray-50">מוצר</th>
                <th className="p-2">עלות ₪</th>
                <th className="p-2">ספק ₪</th>
                <th className="p-2">מוקדמת ₪</th>
                <th className="p-2">רגילה ₪</th>
                <th className="p-2 bg-blue-50">כמות עלות</th>
                <th className="p-2 bg-blue-50">כמות ספק</th>
                <th className="p-2 bg-blue-50">כמות מוקדמת</th>
                <th className="p-2 bg-blue-50">כמות רגילה</th>
                <th className="p-2 bg-red-50">פחת</th>
                <th className="p-2">סה"כ עלות</th>
                <th className="p-2">סה"כ פדיון</th>
                <th className="p-2">רווח</th>
              </tr>
            </thead>
            <tbody>
              {current.products.map((p) => {
                const qCost = n(p.qtyCost);
                const qSup = n(p.qtySupplier);
                const qPre = n(p.qtyPreorder);
                const qReg = n(p.qtyRegular);
                const qWaste = n(p.qtyWaste);
                const rowCost = (qCost + qSup + qPre + qReg + qWaste) * p.cost;
                const rowRev =
                  qCost * p.cost +
                  qSup * p.supplier +
                  qPre * p.preorder +
                  qReg * p.regular;
                const rowProfit = rowRev - rowCost;
                return (
                  <tr key={p.id} className="border-b hover:bg-gray-50">
                    <td className="p-2 font-medium sticky right-0 bg-white whitespace-nowrap">
                      {p.name}
                    </td>
                    <td className="p-1">
                      <input
                        type="number"
                        step="0.1"
                        value={p.cost}
                        onChange={(e) => updateProduct(p.id, 'cost', e.target.value)}
                        className="w-14 border rounded p-1 text-center"
                      />
                    </td>
                    <td className="p-1">
                      <input
                        type="number"
                        step="0.1"
                        value={p.supplier}
                        onChange={(e) => updateProduct(p.id, 'supplier', e.target.value)}
                        className="w-14 border rounded p-1 text-center"
                      />
                    </td>
                    <td className="p-1">
                      <input
                        type="number"
                        step="0.1"
                        value={p.preorder}
                        onChange={(e) => updateProduct(p.id, 'preorder', e.target.value)}
                        className="w-14 border rounded p-1 text-center"
                      />
                    </td>
                    <td className="p-1">
                      <input
                        type="number"
                        step="0.1"
                        value={p.regular}
                        onChange={(e) => updateProduct(p.id, 'regular', e.target.value)}
                        className="w-14 border rounded p-1 text-center"
                      />
                    </td>
                    <td className="p-1 bg-blue-50/40">
                      <input
                        type="number"
                        placeholder="0"
                        value={p.qtyCost}
                        onChange={(e) => updateProduct(p.id, 'qtyCost', e.target.value)}
                        className="w-14 border rounded p-1 text-center bg-white"
                      />
                    </td>
                    <td className="p-1 bg-blue-50/40">
                      <input
                        type="number"
                        placeholder="0"
                        value={p.qtySupplier}
                        onChange={(e) => updateProduct(p.id, 'qtySupplier', e.target.value)}
                        className="w-14 border rounded p-1 text-center bg-white"
                      />
                    </td>
                    <td className="p-1 bg-blue-50/40">
                      <input
                        type="number"
                        placeholder="0"
                        value={p.qtyPreorder}
                        onChange={(e) => updateProduct(p.id, 'qtyPreorder', e.target.value)}
                        className="w-14 border rounded p-1 text-center bg-white"
                      />
                    </td>
                    <td className="p-1 bg-blue-50/40">
                      <input
                        type="number"
                        placeholder="0"
                        value={p.qtyRegular}
                        onChange={(e) => updateProduct(p.id, 'qtyRegular', e.target.value)}
                        className="w-14 border rounded p-1 text-center bg-white"
                      />
                    </td>
                    <td className="p-1 bg-red-50/40">
                      <input
                        type="number"
                        placeholder="0"
                        value={p.qtyWaste}
                        onChange={(e) => updateProduct(p.id, 'qtyWaste', e.target.value)}
                        className="w-14 border rounded p-1 text-center bg-white"
                      />
                    </td>
                    <td className="p-2 whitespace-nowrap">{rowCost.toFixed(2)}</td>
                    <td className="p-2 whitespace-nowrap">{rowRev.toFixed(2)}</td>
                    <td
                      className={`p-2 font-bold whitespace-nowrap ${
                        rowProfit < 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {rowProfit.toFixed(2)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* קופת מזומן — פתיחה וסגירה */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(['openCash', 'closeCash'] as const).map((type) => (
          <div key={type} className="bg-white rounded-xl shadow-sm border p-4 space-y-2">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="font-bold text-sm">
                {type === 'openCash' ? 'פתיחת קופה' : 'סגירת קופה'}
              </h3>
              <span className="font-bold text-blue-700">
                {(type === 'openCash' ? totals.openTotal : totals.closeTotal).toFixed(2)} ₪
              </span>
            </div>
            <div className="space-y-1.5">
              {current[type].map((c) => (
                <div key={c.denom} className="flex items-center justify-between text-sm">
                  <span>{c.label}</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      placeholder="0"
                      value={c.qty}
                      onChange={(e) => updateCash(type, c.denom, e.target.value)}
                      className="w-20 border rounded p-1 text-center"
                    />
                    <span className="w-20 text-left text-gray-600">
                      {(c.denom * n(c.qty)).toFixed(2)} ₪
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* תקבולים, הוצאות ותשלומים */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {(
          [
            {
              key: 'receipts',
              title: 'תקבולים (ביט / נחמה / אחר)',
              total: totals.totalReceipts,
            },
            {
              key: 'expenses',
              title: 'הוצאות תפעול (עובד / דלק)',
              total: totals.totalExpenses,
            },
            {
              key: 'payments',
              title: 'תשלומים לספק / מאפייה',
              total: totals.totalPayments,
            },
          ] as const
        ).map(({ key, title, total }) => (
          <div key={key} className="bg-white rounded-xl shadow-sm border p-4 space-y-3">
            <div className="flex justify-between items-center border-b pb-2">
              <h3 className="font-bold text-sm">{title}</h3>
              <span className="font-bold text-gray-800">{total.toFixed(2)} ₪</span>
            </div>
            <div className="space-y-2">
              {current[key].map((row) => (
                <div key={row.id} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    placeholder="תיאור"
                    value={row.desc}
                    onChange={(e) => updateMoneyRow(key, row.id, 'desc', e.target.value)}
                    className="flex-1 border rounded p-1.5 text-sm"
                  />
                  <input
                    type="number"
                    placeholder="סכום"
                    value={row.amount}
                    onChange={(e) => updateMoneyRow(key, row.id, 'amount', e.target.value)}
                    className="w-20 border rounded p-1.5 text-sm text-center"
                  />
                  <button
                    onClick={() => removeMoneyRow(key, row.id)}
                    className="text-red-500 px-1.5 text-lg leading-none"
                    title="מחק שורה"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <button
              onClick={() => addMoneyRow(key)}
              className="w-full text-xs border border-dashed rounded-lg py-1.5 text-gray-600 hover:bg-gray-50"
            >
              + הוסף שורה
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
