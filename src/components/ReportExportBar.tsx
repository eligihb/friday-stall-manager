import React, { useState } from 'react';
import { FileSpreadsheet, MessageCircle, Printer, X } from 'lucide-react';
import { IconTooltipButton } from './ui/IconTooltipButton';
import { printHtmlReport } from '../lib/printReport';

export interface ReportExportBarProps {
  title: string;
  periodLabel: string;
  filename: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  summaryRow?: Array<string | number>;
  whatsappLines?: string[];
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * סרגל פעולות אייקונים בלבד עבור דוחות וכרטסות:
 * 1) הדפסה (מסך תצוגה מקדימה נקי + window.print)
 * 2) ייצוא אקסל (CSV UTF-8 עם BOM לעברית תקינה, כותרות ושורת סיכום)
 * 3) שיתוף בוואטסאפ (טקסט מסודר ל-wa.me או navigator.share במובייל)
 */
export function ReportExportBar({
  title,
  periodLabel,
  filename,
  headers,
  rows,
  summaryRow,
  whatsappLines,
}: ReportExportBarProps) {
  const [previewOpen, setPreviewOpen] = useState(false);

  const handleExportExcel = () => {
    const allRows: Array<Array<string | number>> = [
      [title, periodLabel],
      [],
      headers,
      ...rows,
      ...(summaryRow ? [summaryRow] : []),
    ];
    const csv = allRows.map((r) => r.map(escapeCsvCell).join(',')).join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleShareWhatsApp = async () => {
    const bodyLines =
      whatsappLines && whatsappLines.length > 0
        ? whatsappLines
        : [
            `*${title}*`,
            periodLabel,
            '──────────────',
            ...rows.slice(0, 25).map((r) => r.filter((c) => String(c).trim() !== '').join(' · ')),
            ...(summaryRow
              ? ['──────────────', `*${summaryRow.filter((c) => String(c).trim() !== '').join(' · ')}*`]
              : []),
          ];
    const text = bodyLines.join('\n');

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function' && /Mobi|Android|iPhone/i.test(navigator.userAgent)) {
      try {
        await navigator.share({ title, text });
        return;
      } catch {
        // fallback ל-wa.me
      }
    }
    const url = `https://wa.me/?text=${encodeURIComponent(text)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <>
      <div className="inline-flex items-center gap-1.5 print:hidden">
        <IconTooltipButton
          icon={<Printer className="w-4 h-4" />}
          tooltip="תצוגה להדפסה"
          onClick={() => setPreviewOpen(true)}
        />
        <IconTooltipButton
          icon={<FileSpreadsheet className="w-4 h-4 text-emerald-700" />}
          tooltip="ייצוא לאקסל"
          onClick={handleExportExcel}
          variant="success"
        />
        <IconTooltipButton
          icon={<MessageCircle className="w-4 h-4 text-[#16A34A]" />}
          tooltip="שיתוף בוואטסאפ"
          onClick={() => void handleShareWhatsApp()}
          variant="success"
        />
      </div>

      {/* מסך תצוגה מקדימה נקי להדפסה */}
      {previewOpen && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-2 sm:p-4 overflow-y-auto print:static print:bg-white print:p-0">
          <div className="w-full max-w-3xl bg-white rounded-3xl border border-[#E8D5BE] shadow-xl overflow-hidden my-auto max-h-[92vh] flex flex-col print:max-h-none print:shadow-none print:border-0">
            <div className="px-4 py-3 bg-[#1E242B] text-white flex items-center justify-between gap-2 print:bg-white print:text-slate-900 print:border-b print:border-slate-300">
              <div>
                <h3 className="text-sm sm:text-base font-extrabold">{title}</h3>
                <div className="text-xs text-stone-300 print:text-slate-600">{periodLabel}</div>
              </div>
              <div className="flex items-center gap-2 print:hidden">
                <button
                  type="button"
                  onClick={() =>
                    printHtmlReport({
                      title,
                      periodLabel,
                      headers,
                      rows,
                      summaryRow,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>הדפס</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewOpen(false)}
                  aria-label="סגור"
                  className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-4 overflow-auto flex-1">
              <table className="w-full text-right border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="bg-[#FAF6F0] border-b border-[#E8D5BE]">
                    {headers.map((h, i) => (
                      <th key={i} className="px-3 py-2 font-extrabold text-slate-800 whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E6D8]">
                  {rows.map((r, ri) => (
                    <tr key={ri} className="hover:bg-[#FDFBF7]">
                      {r.map((cell, ci) => (
                        <td key={ci} className="px-3 py-2 text-slate-800">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {summaryRow && (
                  <tfoot>
                    <tr className="bg-[#FAF6F0] border-t-2 border-[#E8D5BE] font-extrabold text-slate-900">
                      {summaryRow.map((cell, ci) => (
                        <td key={ci} className="px-3 py-2.5">
                          {cell}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
