import React from 'react';
import { Check, Save } from 'lucide-react';

interface SaveButtonProps {
  saving?: boolean;
  saved?: boolean;
  label?: string;
  savingLabel?: string;
  savedLabel?: string;
  type?: 'submit' | 'button';
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
}

/**
 * כפתור "שמור" אחיד בכל האפליקציה:
 * בעת שמירה מוצלחת מתחלף מיידית לכחול (bg-blue-600) עם "✓ נשמר",
 * וחוזר למצב רגיל כשמתבצע שינוי נוסף בשדה כלשהו.
 */
export function SaveButton({
  saving = false,
  saved = false,
  label = 'שמור',
  savingLabel = 'שומר...',
  savedLabel = '✓ נשמר',
  type = 'submit',
  onClick,
  disabled = false,
  className = '',
}: SaveButtonProps) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || saving}
      className={`inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl font-extrabold text-xs sm:text-sm transition-colors disabled:opacity-60 ${
        saved
          ? 'bg-blue-600 hover:bg-blue-700 text-white shadow-sm'
          : 'bg-[#C85A17] hover:bg-[#A9440F] text-white shadow-sm'
      } ${className}`}
    >
      {saved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
      <span>{saving ? savingLabel : saved ? savedLabel : label}</span>
    </button>
  );
}
