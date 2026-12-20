import React from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';

interface TableExportActionsProps {
  onExportExcel?: () => void;
  onPrint?: () => void;
  excelLabel?: string;
  printLabel?: string;
  compact?: boolean;
  className?: string;
}

/**
 * סרגל פעולות אחיד לכל טבלה ודוח במערכת: ייצוא אקסל (CSV עם UTF-8 BOM לעברית) + הדפסה נקייה.
 */
export function TableExportActions({
  onExportExcel,
  onPrint,
  excelLabel = 'ייצוא אקסל',
  printLabel = 'הדפסה',
  compact = false,
  className = '',
}: TableExportActionsProps) {
  const handlePrint = () => {
    if (onPrint) {
      onPrint();
    } else {
      window.print();
    }
  };

  const pad = compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs';

  return (
    <div className={`inline-flex items-center gap-1.5 flex-wrap print:hidden ${className}`}>
      {onExportExcel && (
        <button
          type="button"
          onClick={onExportExcel}
          className={`inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-900 font-extrabold transition-colors ${pad}`}
          title="ייצוא הטבלה לקובץ אקסל (CSV)"
        >
          <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
          <span>{excelLabel}</span>
        </button>
      )}
      <button
        type="button"
        onClick={handlePrint}
        className={`inline-flex items-center gap-1.5 rounded-xl bg-white hover:bg-[#FAF6F0] border border-[#E8D5BE] text-slate-800 font-extrabold transition-colors ${pad}`}
        title="הדפסה או שמירה כ-PDF"
      >
        <Printer className="w-3.5 h-3.5 shrink-0" />
        <span>{printLabel}</span>
      </button>
    </div>
  );
}
