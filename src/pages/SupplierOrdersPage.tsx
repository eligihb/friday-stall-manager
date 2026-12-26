import React from 'react';
import { UsersDirectoryView } from '../components/UsersDirectoryView';

/**
 * מסך ספקים, משלמים ולקוחות — תצוגה נקייה ב-2 רמות:
 * רמה 1: מבט-על בבלוקים לבנים נקיים עם חיפוש ו-3 לשוניות (הכל | לקוחות | ספקים ומשלמים)
 * רמה 2: תיק מלא בלחיצה (כותרת קומפקטית + 3 לשוניות: הזמנות | כרטסת ותשלומים | הגדרות)
 */
export function SupplierOrdersPage() {
  return <UsersDirectoryView showHeader defaultTab="suppliers_payers" />;
}
