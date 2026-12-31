import React, { useEffect, useState, useCallback } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import {
  BarChart3,
  Download,
  Banknote,
  Smartphone,
  Landmark,
  Users,
  TrendingUp,
  TrendingDown,
  HeartHandshake,
  AlertOctagon,
  ChevronLeft,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatILS, formatPercent, getNextFridayISO, ROLE_LABELS } from '../lib/format';
import { downloadCsv } from '../lib/csvExport';
import { printHtmlReport } from '../lib/printReport';
import { TableExportActions } from '../components/TableExportActions';
import { FridayChannelProfitCard } from '../components/FridayChannelProfitCard';
import {
  PeriodSelector,
  createDefaultPeriodSelection,
  resolvePeriodSelection,
  type PeriodSelection,
} from '../components/PeriodSelector';
import { WasteTrackingSheet } from '../components/WasteTrackingSheet';
import { AnalyticsSection } from '../components/AnalyticsSection';
import { PnLDrilldownModal, type PnLDrilldownTrack } from '../components/PnLDrilldownModal';
import type { Order, PnlReportResponse } from '../types';

export function ReportsPage() {
  const [drillTrack, setDrillTrack] = useState<PnLDrilldownTrack | null>(null);
  const [periodSel, setPeriodSel] = useState<PeriodSelection>(() =>
    createDefaultPeriodSelection(getNextFridayISO())
  );
  const [availableFridays, setAvailableFridays] = useState<string[]>([]);
  const [report, setReport] = useState<PnlReportResponse | null>(null);
  const [wasteOpen, setWasteOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<{ orders: Order[] }>('/api/orders')
      .then((res) => {
        const set = new Set<string>();
        for (const o of res.orders || []) {
          if (o.friday_date) set.add(o.friday_date);
        }
        setAvailableFridays(Array.from(set).sort());
      })
      .catch(() => {});
  }, []);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const resolved = resolvePeriodSelection(periodSel, availableFridays);
      const qs = new URLSearchParams();
      if (periodSel.mode === 'friday') {
        qs.set('mode', 'friday');
        qs.set('friday_date', periodSel.fridayDate);
      } else if (periodSel.mode === 'month') {
        qs.set('mode', 'month');
        qs.set('month', periodSel.month);
      } else {
        qs.set('mode', 'custom');
        qs.set('from_date', resolved.fromDate || '2020-01-01');
        qs.set('to_date', resolved.toDate || '2099-12-31');
      }

      const data = await apiFetch<PnlReportResponse>(`/api/finance/pnl?${qs.toString()}`);
      setReport(data);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת הדוחות');
    } finally {
      setLoading(false);
    }
  }, [periodSel, availableFridays]);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const printFullPnlReport = () => {
    if (!report) return;
    const p = report.pnl;
    const sub = report.subsidized;
    const resolved = resolvePeriodSelection(periodSel, availableFridays);
    printHtmlReport({
      title: 'דוח רווח והפסד וניתוח נתונים',
      periodLabel: `תקופה: ${resolved.label}`,
      headers: ['סעיף', 'סכום (₪)'],
      rows: [
        ['הכנסות מסחריות — הזמנות לקוחות', p.customer_orders_revenue],
        ['הכנסות מסחריות — הזמנות ספקים', p.supplier_orders_revenue],
        ['הכנסות מסחריות — קופת דוכן (מזומן)', p.walkin_stall_cash],
        ['הכנסות מסחריות — קופת דוכן (ביט)', p.walkin_stall_bit ?? 0],
        ['הכנסות מסחריות — קופת דוכן (פייבוקס)', p.walkin_stall_paybox],
        ['הכנסות מסחריות — קופת דוכן (העברה בנקאית)', p.walkin_stall_transfer],
        ['סה״כ הכנסות מסחריות', p.total_revenue],
        ['עלות המכר המסחרי (COGS)', -p.total_cogs],
        ['פחת סוף יום', -p.waste_cost],
        ['רווח גולמי מסחרי', p.gross_profit],
        ['הוצאות תפעול משתנות', -p.variable_expenses],
        ['הוצאות קבועות יחסיות', -p.prorated_fixed_expenses],
        ['עלות חבילות מסובסדות בתקופה (סעיף נפרד)', sub.period_cost],
      ],
      summaryRow: ['רווח נקי מסחרי', p.net_profit],
    });
  };

  const exportPnlCsv = () => {
    if (!report) return;
    const p = report.pnl;
    const sub = report.subsidized;
    downloadCsv(
      `דוח-רווח-והפסד-${report.period.label}.csv`,
      ['סעיף', 'סכום (₪)'],
      [
        ['הכנסות מסחריות — הזמנות לקוחות', p.customer_orders_revenue],
        ['הכנסות מסחריות — הזמנות ספקים', p.supplier_orders_revenue],
        ['הכנסות מסחריות — קופת דוכן (מזומן)', p.walkin_stall_cash],
        ['הכנסות מסחריות — קופת דוכן (ביט)', p.walkin_stall_bit ?? 0],
        ['הכנסות מסחריות — קופת דוכן (פייבוקס)', p.walkin_stall_paybox],
        ['הכנסות מסחריות — קופת דוכן (העברה בנקאית)', p.walkin_stall_transfer],
        ['סה״כ הכנסות מסחריות', p.total_revenue],
        ['עלות המכר המסחרי — הזמנות (לקוחות וספקים)', -p.orders_cogs],
        ['עלות המכר המסחרי — מלאי דוכן שנמכר', -p.extra_stall_cogs],
        ['סה״כ עלות המכר המסחרי (COGS)', -p.total_cogs],
        ['פחת סוף יום (יחידות שלא נמכרו)', -p.waste_cost],
        ['רווח גולמי מסחרי', p.gross_profit],
        ['אחוז רווח גולמי מסחרי (%)', p.gross_margin_pct],
        ['הוצאות תפעול משתנות (שכר עובד, דלק, כביש 6 וכו׳)', -p.variable_expenses],
        ['הוצאות קבועות יחסיות', -p.prorated_fixed_expenses],
        ['רווח נקי מסחרי', p.net_profit],
        ['אחוז רווח נקי מסחרי (%)', p.net_margin_pct],
        ['--- סעיף נפרד: הוצאות הזמנות מסובסדות ---', ''],
        ['עלות חבילות מסובסדות בתקופה', sub.period_cost],
        ['בניכוי תקבולים שהתקבלו בתקופה', -sub.period_receipts],
        ['נטו הוצאת סבסוד לתקופה', sub.period_net_expense],
        ['נטו הוצאת סבסוד מצטברת (כל התקופות)', sub.cumulative_net_expense],
      ]
    );
  };

  const exportReconciliationCsv = () => {
    if (!report) return;
    const r = report.reconciliation;
    downloadCsv(
      `התאמת-קופה-${report.period.label}.csv`,
      ['אמצעי תשלום', 'נכנס (₪)', 'יצא (₪)', 'נטו בקופה / חשבון (₪)'],
      [
        ['מזומן (קופה פיזית)', r.cash.in, r.cash.out, r.cash.net],
        ['ביט (Bit)', r.bit?.in ?? 0, r.bit?.out ?? 0, r.bit?.net ?? 0],
        ['פייבוקס', r.paybox.in, r.paybox.out, r.paybox.net],
        ['העברה בנקאית', r.transfer.in, r.transfer.out, r.transfer.net],
        ['סה״כ דיגיטלי (פייבוקס + העברה)', r.digital_combined.in, r.digital_combined.out, r.digital_combined.net],
        ['סה״כ כולל', r.total_in, r.total_out, r.total_net],
      ]
    );
  };

  const exportBalancesCsv = () => {
    if (!report) return;
    downloadCsv(
      `דוח-חייבים-וזכאים-${getIsraelTodayISO()}.csv`,
      ['שם', 'תפקיד', 'טלפון', 'אימייל', 'סטטוס', 'יתרה (₪)', 'הערות'],
      report.open_balances.items.map((u) => [
        u.name,
        ROLE_LABELS[u.role],
        u.phone,
        u.email,
        u.balance < 0 ? 'חוב פתוח' : 'יתרת זכות',
        u.balance,
        u.notes,
      ])
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-serif text-3xl font-bold text-slateink-800">דוחות וניתוח נתונים</h2>
            <p className="text-sm text-slate-600 mt-1">
              דירוג מוצרים, השוואת תקופות, גרף מגמות, ודוח רווח והפסד מלא (כולל פחת והתאמת קופה).
            </p>
          </div>
          <TableExportActions
            onExportExcel={exportPnlCsv}
            onPrint={printFullPnlReport}
            excelLabel="ייצוא דוח לאקסל"
            printLabel="הדפסה / PDF"
          />
        </div>
      </div>

      {/* בורר תקופה אחיד: שישי בודד | חודש | בחירת שבועות | הכל */}
      <PeriodSelector
        value={periodSel}
        onChange={setPeriodSel}
        availableFridays={availableFridays}
      />

      {/* פיצול רווחיות ליום שישי לפי מסלול (הפרדת הזמנות מוקדמות + הזנת ריכוז מהיר לשישי קודם) */}
      <FridayChannelProfitCard
        externalFridayDate={periodSel.mode === 'friday' ? periodSel.fridayDate : undefined}
      />

      {error && (
        <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
          {error}
        </div>
      )}

      {loading || !report ? (
        <div className="bg-white rounded-3xl p-12 text-center text-slate-400 border border-[#E8D5BE]">
          מפיק דוחות כספיים...
        </div>
      ) : (
        <>
          {/* כרטיסי שורה תחתונה — כל כרטיס לחיץ לפירוט המקור */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 tabular-nums">
            <button
              type="button"
              onClick={() => setDrillTrack('revenue')}
              className="text-right bg-white rounded-2xl p-4 sm:p-5 border border-[#E8D5BE] hover:border-emerald-400 hover:bg-emerald-50/20 shadow-soft cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                <span>הכנסות מסחריות</span>
                <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />
              </div>
              <div className="text-xl sm:text-2xl font-extrabold text-slate-900 mt-2">
                {formatILS(report.pnl.total_revenue)}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setDrillTrack('expenses')}
              className="text-right bg-white rounded-2xl p-4 sm:p-5 border border-[#E8D5BE] hover:border-amber-400 hover:bg-amber-50/20 shadow-soft cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                <span>רווח גולמי מסחרי</span>
                <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />
              </div>
              <div className="text-xl sm:text-2xl font-extrabold text-amber-800 mt-2">
                {formatILS(report.pnl.gross_profit)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                מרווח: {formatPercent(report.pnl.gross_margin_pct)}
                {report.pnl.waste_cost > 0 && ` · פחת ${formatILS(report.pnl.waste_cost)}`}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setDrillTrack('revenue')}
              className="text-right bg-white rounded-2xl p-4 sm:p-5 border border-[#E8D5BE] hover:border-emerald-400 hover:bg-emerald-50/20 shadow-soft cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                <span>רווח נקי מסחרי</span>
                <span className="inline-flex items-center gap-1">
                  {report.pnl.net_profit >= 0 ? (
                    <TrendingUp className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <TrendingDown className="w-4 h-4 text-red-600" />
                  )}
                  <ChevronLeft className="w-3.5 h-3.5 text-slate-400" />
                </span>
              </div>
              <div
                className={`text-xl sm:text-2xl font-extrabold mt-2 ${
                  report.pnl.net_profit >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {formatILS(report.pnl.net_profit)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                שיעור רווח נקי: {formatPercent(report.pnl.net_margin_pct)}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setDrillTrack('expenses')}
              className="text-right bg-purple-50/70 rounded-2xl p-4 sm:p-5 border border-purple-200 hover:border-purple-400 shadow-soft cursor-pointer transition-colors"
            >
              <div className="flex items-center justify-between text-xs font-bold text-purple-900">
                <span>נטו הוצאת סבסוד (נפרד)</span>
                <ChevronLeft className="w-3.5 h-3.5 text-purple-500" />
              </div>
              <div className="text-xl sm:text-2xl font-extrabold text-purple-900 mt-2">
                {formatILS(report.subsidized.period_net_expense)}
              </div>
              <div className="text-xs text-purple-700 mt-0.5">
                מצטבר כולל: {formatILS(report.subsidized.cumulative_net_expense)}
              </div>
            </button>
          </div>

          {/* 1. דוח רווח והפסד מסחרי (P&L) */}
          <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F3E9DC] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <BarChart3 className="w-5 h-5 text-[#C85A17]" />
                <div>
                  <h3 className="font-serif text-2xl font-bold text-slate-900">
                    דוח רווח והפסד מסחרי (P&L)
                  </h3>
                  <p className="text-xs text-slate-500">
                    תקופה: {report.period.label} · הזמנות מסובסדות מוחרגות ומוצגות בסעיף נפרד למטה
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => setWasteOpen(true)}
                  className="flex-1 sm:flex-none min-h-[48px] md:min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-xs font-bold text-red-800"
                >
                  <AlertOctagon className="w-4 h-4 shrink-0" />
                  <span>עדכן פחת סוף יום</span>
                </button>
                <button
                  type="button"
                  onClick={exportPnlCsv}
                  className="flex-1 sm:flex-none min-h-[48px] md:min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-xs font-bold text-slate-800"
                >
                  <Download className="w-4 h-4 text-[#C85A17] shrink-0" />
                  <span>ייצוא P&L (CSV)</span>
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4 tabular-nums text-sm">
              {/* הכנסות מסחריות */}
              <div className="space-y-1.5">
                <div className="text-xs font-extrabold uppercase tracking-wide text-emerald-800">
                  הכנסות מסחריות (Commercial Revenue)
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC]">
                  <span className="text-slate-600">הזמנות לקוחות</span>
                  <span className="font-semibold">{formatILS(report.pnl.customer_orders_revenue)}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC]">
                  <span className="text-slate-600">הזמנות ספקים סיטונאיים</span>
                  <span className="font-semibold">{formatILS(report.pnl.supplier_orders_revenue)}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC] gap-2">
                  <span className="text-slate-600">
                    פדיון דוכן חופשי (מזומן: {formatILS(report.pnl.walkin_stall_cash)}
                    {(report.pnl.walkin_stall_bit ?? 0) > 0
                      ? ` · ביט: ${formatILS(report.pnl.walkin_stall_bit ?? 0)}`
                      : ''}
                    {' · '}פייבוקס: {formatILS(report.pnl.walkin_stall_paybox)}
                    {report.pnl.walkin_stall_transfer > 0
                      ? ` · העברה: ${formatILS(report.pnl.walkin_stall_transfer)}`
                      : ''}
                    )
                  </span>
                  <span className="font-semibold shrink-0">{formatILS(report.pnl.walkin_stall_revenue)}</span>
                </div>
                <div className="flex justify-between py-2 bg-emerald-50/70 px-3 rounded-xl font-extrabold text-emerald-900">
                  <span>סה״כ הכנסות מסחריות</span>
                  <span>{formatILS(report.pnl.total_revenue)}</span>
                </div>
              </div>

              {/* עלות המכר המסחרי + פחת */}
              <div className="space-y-1.5">
                <div className="text-xs font-extrabold uppercase tracking-wide text-amber-800">
                  בניכוי: עלות המכר המסחרי (COGS) ופחת סוף יום
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC]">
                  <span className="text-slate-600">עלות סחורה להזמנות (לקוחות + ספקים)</span>
                  <span className="font-semibold text-red-700">-{formatILS(report.pnl.orders_cogs)}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC]">
                  <span className="text-slate-600">
                    עלות מלאי דוכן שנמכר ({report.pnl.extra_stall_units} יח׳)
                  </span>
                  <span className="font-semibold text-red-700">-{formatILS(report.pnl.extra_stall_cogs)}</span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC]">
                  <span className="text-red-800 font-semibold">
                    בניכוי: פחת סוף יום שישי ({report.pnl.waste_units} יח׳ שלא נמכרו)
                  </span>
                  <span className="font-bold text-red-700">-{formatILS(report.pnl.waste_cost)}</span>
                </div>
                <div className="flex justify-between py-2.5 bg-amber-50 px-3 rounded-xl font-extrabold text-amber-950 text-base">
                  <span>= רווח גולמי מסחרי ({formatPercent(report.pnl.gross_margin_pct)})</span>
                  <span>{formatILS(report.pnl.gross_profit)}</span>
                </div>
              </div>

              {/* הוצאות תפעול וקבועות */}
              <div className="space-y-1.5">
                <div className="text-xs font-extrabold uppercase tracking-wide text-red-800">
                  בניכוי: הוצאות תפעול והוצאות קבועות
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC]">
                  <span className="text-slate-600">הוצאות תפעול משתנות (שכר עובד, דלק, כביש 6 וכו׳)</span>
                  <span className="font-semibold text-red-700">
                    -{formatILS(report.pnl.variable_expenses)}
                  </span>
                </div>
                {report.pnl.expense_breakdown.length > 0 && (
                  <div className="pr-4 space-y-1 text-xs text-slate-500">
                    {report.pnl.expense_breakdown.map((eb) => (
                      <div key={eb.category} className="flex justify-between">
                        <span>• {eb.category}</span>
                        <span>-{formatILS(eb.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
                {report.pnl.bakery_cash_purchases > 0 && (
                  <div className="text-xs text-slate-500 bg-[#FAF6F0] px-3 py-2 rounded-xl border border-[#E8D5BE]">
                    לידיעה: רכש מאפייה במזומן שנרשם ביומן ({formatILS(report.pnl.bakery_cash_purchases)}) מופחת מהתאמת קופת המזומן ואינו נספר כפול כאן כי עלות הסחורה כבר מחושבת ב-COGS ובפחת.
                  </div>
                )}
                <div className="flex justify-between py-1.5 border-b border-[#F3E9DC]">
                  <span className="text-slate-600">הוצאות קבועות יחסיות לתקופה</span>
                  <span className="font-semibold text-red-700">
                    -{formatILS(report.pnl.prorated_fixed_expenses)}
                  </span>
                </div>
                {report.pnl.prorated_fixed_items.length > 0 && (
                  <div className="pr-4 space-y-1 text-xs text-slate-500">
                    {report.pnl.prorated_fixed_items.map((fi) => (
                      <div key={fi.id} className="flex justify-between">
                        <span>
                          • {fi.name} ({fi.frequency === 'weekly' ? 'שבועי' : 'חודשי'}:{' '}
                          {formatILS(fi.base_amount)})
                        </span>
                        <span>-{formatILS(fi.prorated_amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* שורה תחתונה - רווח נקי מסחרי */}
              <div
                className={`flex items-center justify-between p-4 rounded-2xl font-extrabold text-lg ${
                  report.pnl.net_profit >= 0
                    ? 'bg-[#1E242B] text-white'
                    : 'bg-red-700 text-white'
                }`}
              >
                <div>
                  <div>= רווח נקי מסחרי</div>
                  <div className="text-xs font-normal text-amber-300">
                    שיעור רווחיות נטו: {formatPercent(report.pnl.net_margin_pct)}
                  </div>
                </div>
                <span className="text-2xl">{formatILS(report.pnl.net_profit)}</span>
              </div>
            </div>
          </div>

          {/* 2. סעיף נפרד בתחתית: הוצאות הזמנות מסובסדות */}
          <div className="bg-white rounded-3xl border-2 border-purple-200 shadow-soft overflow-hidden">
            <div className="px-5 py-4 bg-purple-50/70 border-b border-purple-200 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-purple-700 text-white flex items-center justify-center shrink-0">
                  <HeartHandshake className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-serif text-2xl font-bold text-purple-950">
                    הוצאות הזמנות מסובסדות (סעיף חשבונאי נפרד)
                  </h3>
                  <p className="text-xs text-purple-800">
                    מוחרג מהדוח המסחרי · עלות החבילות המסובסדות בניכוי התשלומים החודשיים שהתקבלו
                  </p>
                </div>
              </div>
            </div>

            <div className="p-5 space-y-4 tabular-nums text-sm">
              <div className="space-y-1.5">
                <div className="flex justify-between py-1.5 border-b border-purple-100">
                  <span className="text-slate-700">
                    סה״כ עלות חבילות מסובסדות בתקופה ({report.subsidized.period_units} יח׳)
                  </span>
                  <span className="font-bold text-slate-900">
                    {formatILS(report.subsidized.period_cost)}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-purple-100">
                  <span className="text-emerald-800">בניכוי: תקבולים חודשיים שהתקבלו בתקופה</span>
                  <span className="font-bold text-emerald-700">
                    -{formatILS(report.subsidized.period_receipts)}
                  </span>
                </div>
                <div className="flex justify-between items-center p-3.5 rounded-2xl bg-purple-700 text-white font-extrabold text-base">
                  <div>
                    <div>= נטו הוצאת סבסוד (לתקופה הנבחרת)</div>
                    <div className="text-xs font-normal text-purple-200">
                      פער סבסוד מצטבר כולל (כל התקופות): {formatILS(report.subsidized.cumulative_net_expense)}{' '}
                      (עלות {formatILS(report.subsidized.cumulative_cost)} − תקבולים{' '}
                      {formatILS(report.subsidized.cumulative_receipts)})
                    </div>
                  </div>
                  <span className="text-xl shrink-0">{formatILS(report.subsidized.period_net_expense)}</span>
                </div>
              </div>

              {report.subsidized.entities.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                  {report.subsidized.entities.map((ent) => (
                    <div
                      key={ent.id}
                      className="rounded-2xl border border-purple-100 bg-purple-50/40 p-3 space-y-1 text-xs"
                    >
                      <div className="font-extrabold text-purple-950 text-sm">{ent.name}</div>
                      <div className="flex justify-between text-slate-600">
                        <span>עלות בתקופה:</span>
                        <span className="font-bold">{formatILS(ent.period_cost)}</span>
                      </div>
                      <div className="flex justify-between text-emerald-700">
                        <span>תקבולים בתקופה:</span>
                        <span className="font-bold">-{formatILS(ent.period_receipts)}</span>
                      </div>
                      <div className="pt-1 border-t border-purple-200 flex justify-between font-extrabold text-purple-900">
                        <span>נטו פער מצטבר:</span>
                        <span>{formatILS(ent.cumulative_net_gap)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 3. התאמת קופה — מזומן, ביט, פייבוקס והעברה בנקאית */}
          <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F3E9DC] flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-serif text-2xl font-bold text-slate-900">
                  התאמת קופה — מזומן, ביט, פייבוקס והעברה בנקאית
                </h3>
                <p className="text-xs text-slate-500">
                  הפרדה מלאה בין צפי המזומן הפיזי במגירה לבין תקבולים ותשלומים בביט, בפייבוקס ובהעברה בנקאית.
                </p>
              </div>
              <button
                type="button"
                onClick={exportReconciliationCsv}
                className="w-full sm:w-auto min-h-[48px] md:min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-xs font-bold text-slate-800"
              >
                <Download className="w-4 h-4 text-[#C85A17] shrink-0" />
                <span>ייצוא התאמת קופה (CSV)</span>
              </button>
            </div>

            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
              <div className="rounded-2xl border-2 border-emerald-200 bg-emerald-50/40 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-emerald-950">מזומן (קופה פיזית)</span>
                  <Banknote className="w-5 h-5 text-emerald-700" />
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>מזומן נכנס:</span>
                  <span className="font-bold text-emerald-700">+{formatILS(report.reconciliation.cash.in)}</span>
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>מזומן יוצא:</span>
                  <span className="font-bold text-red-700">-{formatILS(report.reconciliation.cash.out)}</span>
                </div>
                <div className="pt-2 border-t border-emerald-200 flex justify-between font-extrabold text-base text-emerald-900">
                  <span>צפי במגירה:</span>
                  <span>{formatILS(report.reconciliation.cash.net)}</span>
                </div>
              </div>

              <div className="rounded-2xl border border-cyan-200 bg-cyan-50/40 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-cyan-950">ביט (Bit)</span>
                  <Smartphone className="w-5 h-5 text-cyan-700" />
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>נכנס בביט:</span>
                  <span className="font-bold text-emerald-700">+{formatILS(report.reconciliation.bit?.in ?? 0)}</span>
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>יצא בביט:</span>
                  <span className="font-bold text-red-700">-{formatILS(report.reconciliation.bit?.out ?? 0)}</span>
                </div>
                <div className="pt-2 border-t border-cyan-200 flex justify-between font-extrabold text-base text-cyan-900">
                  <span>נטו ביט:</span>
                  <span>{formatILS(report.reconciliation.bit?.net ?? 0)}</span>
                </div>
              </div>

              <div className="rounded-2xl border border-sky-200 bg-sky-50/40 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sky-950">פייבוקס (PayBox)</span>
                  <Smartphone className="w-5 h-5 text-sky-700" />
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>נכנס בפייבוקס:</span>
                  <span className="font-bold text-emerald-700">+{formatILS(report.reconciliation.paybox.in)}</span>
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>יצא בפייבוקס:</span>
                  <span className="font-bold text-red-700">-{formatILS(report.reconciliation.paybox.out)}</span>
                </div>
                <div className="pt-2 border-t border-sky-200 flex justify-between font-extrabold text-base text-sky-900">
                  <span>נטו פייבוקס:</span>
                  <span>{formatILS(report.reconciliation.paybox.net)}</span>
                </div>
              </div>

              <div className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-amber-950">העברה בנקאית</span>
                  <Landmark className="w-5 h-5 text-amber-700" />
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>נכנס בהעברה:</span>
                  <span className="font-bold text-emerald-700">
                    +{formatILS(report.reconciliation.transfer.in)}
                  </span>
                </div>
                <div className="text-xs flex justify-between text-slate-600">
                  <span>יצא בהעברה:</span>
                  <span className="font-bold text-red-700">
                    -{formatILS(report.reconciliation.transfer.out)}
                  </span>
                </div>
                <div className="pt-2 border-t border-amber-200 flex justify-between font-extrabold text-base text-amber-900">
                  <span>נטו בנק:</span>
                  <span>{formatILS(report.reconciliation.transfer.net)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* 4. דוח חייבים וזכאים */}
          <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F3E9DC] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Users className="w-5 h-5 text-[#C85A17]" />
                <div>
                  <h3 className="font-serif text-2xl font-bold text-slate-900">דוח חייבים וזכאים</h3>
                  <p className="text-xs text-slate-500 tabular-nums">
                    סה״כ חובות פתוחים לגבייה:{' '}
                    <span className="font-bold text-red-700">
                      {formatILS(report.open_balances.total_receivables)}
                    </span>{' '}
                    · סה״כ יתרות זכות:{' '}
                    <span className="font-bold text-emerald-700">
                      {formatILS(report.open_balances.total_credits)}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={exportBalancesCsv}
                className="w-full sm:w-auto min-h-[48px] md:min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-xs font-bold text-slate-800"
              >
                <Download className="w-4 h-4 text-[#C85A17] shrink-0" />
                <span>ייצוא חייבים וזכאים (CSV)</span>
              </button>
            </div>

            {report.open_balances.items.length === 0 ? (
              <div className="p-8 text-center text-slate-400 text-sm">
                כל החשבונות מאוזנים! אין יתרות חוב או זכות פתוחות.
              </div>
            ) : (
              <>
                {/* כרטיסיות חייבים וזכאים למובייל (< 768px) */}
                <div className="md:hidden divide-y divide-[#F3E9DC]">
                  {report.open_balances.items.map((u) => (
                    <div key={u.id} className="p-4 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-base text-slate-900 truncate">{u.name}</div>
                          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                            <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-[11px] text-slate-700">
                              {ROLE_LABELS[u.role]}
                            </span>
                            {u.phone && (
                              <span className="tabular-nums" dir="ltr">
                                {u.phone}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="text-left shrink-0 tabular-nums font-extrabold text-sm">
                          {u.balance < 0 ? (
                            <span className="text-red-600">חוב {formatILS(Math.abs(u.balance))}</span>
                          ) : (
                            <span className="text-emerald-700">זכות {formatILS(u.balance)}</span>
                          )}
                        </div>
                      </div>
                      {u.notes && <div className="text-xs text-slate-500">{u.notes}</div>}
                    </div>
                  ))}
                </div>

                {/* טבלה לדסקטופ (>= 768px) */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-[#F3E9DC]/70 text-slate-700 border-b border-[#E8D5BE]">
                        <th className="text-right py-3 px-4 font-bold">שם</th>
                        <th className="text-right py-3 px-4 font-bold">תפקיד</th>
                        <th className="text-right py-3 px-4 font-bold">טלפון</th>
                        <th className="text-right py-3 px-4 font-bold">הערות</th>
                        <th className="text-left py-3 px-4 font-bold">יתרה (חוב / זכות)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3E9DC] tabular-nums">
                      {report.open_balances.items.map((u) => (
                        <tr key={u.id} className="hover:bg-[#FDFBF7]">
                          <td className="py-3 px-4 font-bold text-slate-900">{u.name}</td>
                          <td className="py-3 px-4 text-xs font-semibold text-slate-600">
                            {ROLE_LABELS[u.role]}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600">{u.phone || '—'}</td>
                          <td className="py-3 px-4 text-xs text-slate-500">{u.notes || '—'}</td>
                          <td className="py-3 px-4 text-left font-extrabold">
                            {u.balance < 0 ? (
                              <span className="text-red-600">חוב {formatILS(Math.abs(u.balance))}</span>
                            ) : (
                              <span className="text-emerald-700">זכות {formatILS(u.balance)}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </>
      )}

      {/* מודול ניתוח נתונים: השוואת תקופות, גרף מגמות ודירוג ביצועי מוצרים */}
      {(() => {
        const resolved = resolvePeriodSelection(periodSel, availableFridays);
        const analyticsMode: 'friday' | 'month' | 'custom' =
          periodSel.mode === 'friday'
            ? 'friday'
            : periodSel.mode === 'month'
              ? 'month'
              : 'custom';
        return (
          <AnalyticsSection
            mode={analyticsMode}
            fridayDate={periodSel.fridayDate}
            month={periodSel.month}
            fromDate={resolved.fromDate || '2020-01-01'}
            toDate={resolved.toDate || '2099-12-31'}
          />
        );
      })()}

      <WasteTrackingSheet
        open={wasteOpen}
        initialFriday={periodSel.fridayDate}
        onClose={() => setWasteOpen(false)}
        onSaved={loadReport}
      />

      <PnLDrilldownModal
        open={drillTrack !== null}
        onClose={() => setDrillTrack(null)}
        track={drillTrack || 'revenue'}
        fridayDate={periodSel.fridayDate}
        onDataChanged={() => void loadReport()}
      />
    </div>
  );
}
