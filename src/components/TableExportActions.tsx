import React from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';
import { IconTooltipButton } from './ui/IconTooltipButton';

interface TableExportActionsProps {
  onExportExcel?: () => void;
  onPrint?: () => void;
  excelLabel?: string;
  printLabel?: string;
  compact?: boolean;
  className?: string;
}

/**
 * סרגל פעולות אחיד לכל טבלה ודוח במערכת — באייקונים נקיים עם בועת הסבר צפה (Tooltip).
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

  return (
    <div className={`inline-flex items-center gap-1.5 print:hidden ${className}`}>
      {onExportExcel && (
        <IconTooltipButton
          icon={<FileSpreadsheet className="w-4 h-4 text-emerald-700" />}
          tooltip={excelLabel}
          variant="success"
          size={compact ? 'sm' : 'md'}
          onClick={onExportExcel}
        />
      )}
      <IconTooltipButton
        icon={<Printer className="w-4 h-4 text-slate-700" />}
        tooltip={printLabel}
        size={compact ? 'sm' : 'md'}
        onClick={handlePrint}
      />
    </div>
  );
}
