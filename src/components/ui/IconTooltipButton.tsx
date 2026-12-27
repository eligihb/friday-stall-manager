import React, { useEffect, useRef, useState } from 'react';

export interface IconTooltipButtonProps {
  icon: React.ReactNode;
  tooltip: string;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  variant?: 'default' | 'danger' | 'primary' | 'success' | 'ghost';
  size?: 'sm' | 'md';
  className?: string;
}

const VARIANT_CLS: Record<NonNullable<IconTooltipButtonProps['variant']>, string> = {
  default:
    'bg-[#FAF6F0] hover:bg-[#F3E9DC] border border-[#E8D5BE] text-slate-700',
  danger:
    'bg-white hover:bg-red-50 border border-red-200 text-red-600',
  primary:
    'bg-[#1E242B] hover:bg-slate-800 border border-[#1E242B] text-white',
  success:
    'bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800',
  ghost:
    'bg-transparent hover:bg-black/5 border border-transparent text-slate-600',
};

const SIZE_CLS: Record<NonNullable<IconTooltipButtonProps['size']>, string> = {
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-9 h-9 rounded-xl',
};

/**
 * כפתור אייקון נקי וקומפקטי עם בועת הסבר צפה (Tooltip):
 * - במחשב: מוצג ב-hover / focus
 * - במובייל: לחיצה רגילה מבצעת פעולה מיד; לחיצה ארוכה (~350ms) מציגה בועת הסבר בלי להפעיל בטעות
 */
export function IconTooltipButton({
  icon,
  tooltip,
  onClick,
  disabled = false,
  variant = 'default',
  size = 'sm',
  className = '',
}: IconTooltipButtonProps) {
  const [showTip, setShowTip] = useState(false);
  const longPressTimer = useRef<number | null>(null);
  const hideTimer = useRef<number | null>(null);
  const longPressedRef = useRef(false);

  const clearTimers = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    if (hideTimer.current !== null) {
      window.clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  };

  useEffect(() => clearTimers, []);

  const handleTouchStart = () => {
    longPressedRef.current = false;
    clearTimers();
    longPressTimer.current = window.setTimeout(() => {
      longPressedRef.current = true;
      setShowTip(true);
      hideTimer.current = window.setTimeout(() => setShowTip(false), 1800);
    }, 350);
  };

  const handleTouchEnd = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (longPressedRef.current) {
      e.preventDefault();
      e.stopPropagation();
      longPressedRef.current = false;
      return;
    }
    setShowTip(false);
    onClick?.(e);
  };

  return (
    <span className="relative inline-flex items-center justify-center shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-label={tooltip}
        onClick={handleClick}
        onMouseEnter={() => setShowTip(true)}
        onMouseLeave={() => setShowTip(false)}
        onFocus={() => setShowTip(true)}
        onBlur={() => setShowTip(false)}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        onTouchMove={handleTouchEnd}
        className={`inline-flex items-center justify-center transition-colors disabled:opacity-45 cursor-pointer select-none ${SIZE_CLS[size]} ${VARIANT_CLS[variant]} ${className}`}
      >
        {icon}
      </button>

      {showTip && (
        <span
          role="tooltip"
          className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 z-50 px-2.5 py-1 rounded-lg bg-[#1E242B] text-white text-[11px] font-bold whitespace-nowrap shadow-lg"
        >
          {tooltip}
        </span>
      )}
    </span>
  );
}
