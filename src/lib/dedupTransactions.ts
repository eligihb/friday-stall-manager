import type { Transaction } from '../types';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * בונה חתימה עסקית קנונית לתנועה לזיהוי כפילויות אמיתיות (ללא חסימת תשלומים חלקיים נפרדים עם idempotency_key שונה).
 */
export function buildTransactionBusinessSignature(t: Transaction): string {
  if (t.recurring_key) return `rec:${t.recurring_key}`;
  if (t.uid && t.uid.startsWith('exp_rec_')) return `rec:${t.uid}`;

  const amt = round2(Number(t.amount) || 0).toFixed(2);
  const dt = String(t.date || '').slice(0, 10);
  const cat = String(t.category || '').trim().toLowerCase();
  const type = t.type;

  // אם יש שיוך ישיר להזמנה (order_id או #id בהערה)
  const oidFromNotes = String(t.notes || '').match(/#(\d+)/)?.[1];
  const oid = t.order_id != null ? String(t.order_id) : oidFromNotes || null;
  if (oid) {
    return `ord:${type}:${oid}:${amt}:${dt}:${cat}`;
  }

  const uidKey = t.user_id != null ? String(t.user_id) : 'none';
  const noteKey = String(t.notes || '').trim().toLowerCase();
  return `usr:${type}:${uidKey}:${amt}:${dt}:${cat}:${noteKey}`;
}

export interface DuplicateTransactionGroup {
  signature: string;
  items: Transaction[];
  recommendedKeepId: number;
  extraAmount: number;
}

/**
 * בחירת הרשומה הקנונית המומלצת לשמירה מתוך קבוצת כפילויות:
 * 1. אם רק רשומה אחת מסומנת included_in_stall_closing: true — היא עדיפה.
 * 2. אחרת, אם אחת מסומנת שולמה (status === 'paid' / is_paid === true) והשנייה לא — המשולמת עדיפה.
 * 3. אחרת, ה-id המוקדם ביותר (הקטן ביותר).
 */
export function pickCanonicalTransaction(items: Transaction[]): Transaction {
  const closingOnes = items.filter((t) => Boolean(t.included_in_stall_closing));
  if (closingOnes.length === 1) return closingOnes[0];

  const paidOnes = items.filter((t) => t.status === 'paid' || t.is_paid === true);
  if (paidOnes.length === 1) return paidOnes[0];

  return [...items].sort((a, b) => Number(a.id) - Number(b.id))[0];
}

/**
 * סורק את מערך התנועות ומחזיר קבוצות כפילויות בלבד (לפחות 2 תנועות עם אותה חתימה עסקית).
 * אינו מוחק ואינו משנה שום רשומה!
 */
export function findDuplicateTransactionGroups(transactions: Transaction[]): DuplicateTransactionGroup[] {
  const bySig = new Map<string, Transaction[]>();
  for (const t of transactions) {
    // תשלומים עם idempotency_key שונה ומפורש הם פעולות נפרדות לגיטימיות (כגון תשלומים חלקיים)
    const sig = buildTransactionBusinessSignature(t);
    const list = bySig.get(sig) || [];
    list.push(t);
    bySig.set(sig, list);
  }

  const groups: DuplicateTransactionGroup[] = [];
  for (const [signature, items] of bySig.entries()) {
    if (items.length < 2) continue;
    // אם לכל הפריטים יש idempotency_key שונה ומפורש — אלה תשלומים נפרדים לגיטימיים ולא כפילות
    const explicitKeys = items.map((x) => x.idempotency_key).filter(Boolean);
    if (explicitKeys.length === items.length && new Set(explicitKeys).size === items.length) {
      continue;
    }
    const sorted = [...items].sort((a, b) => Number(a.id) - Number(b.id));
    const canonical = pickCanonicalTransaction(sorted);
    const extraAmount = round2(
      sorted
        .filter((x) => x.id !== canonical.id)
        .reduce((s, x) => s + (Number(x.amount) || 0), 0)
    );
    groups.push({
      signature,
      items: sorted,
      recommendedKeepId: canonical.id,
      extraAmount,
    });
  }
  return groups.sort((a, b) => b.extraAmount - a.extraAmount);
}

/**
 * דה-דופליקציה הגנתית (קריאה בלבד, בזמן חישוב P&L ויתרות כרטסת בלבד):
 * מבטיחה שכפילויות טרם-ניקוי לא ינפחו זכויות לקוח ולא יקזזו מזדמנים פעמיים,
 * תוך שמירה על הדגל included_in_stall_closing אם אחת הרשומות בקבוצה מסומנת.
 */
export function deduplicateTransactionsDefensive(transactions: Transaction[]): Transaction[] {
  const seenUids = new Set<string>();
  const bySig = new Map<string, Transaction[]>();
  const order: string[] = [];

  for (const t of transactions) {
    if (t.uid && seenUids.has(t.uid)) continue;
    if (t.uid) seenUids.add(t.uid);

    // אם יש idempotency_key מפורש — משמש כמפתח ייחודי לתשלום נפרד לגיטימי
    const key = t.idempotency_key ? `idem:${t.idempotency_key}` : buildTransactionBusinessSignature(t);
    if (!bySig.has(key)) {
      bySig.set(key, [t]);
      order.push(key);
    } else {
      bySig.get(key)!.push(t);
    }
  }

  const result: Transaction[] = [];
  for (const key of order) {
    const group = bySig.get(key)!;
    if (group.length === 1) {
      result.push(group[0]);
      continue;
    }
    const canonical = pickCanonicalTransaction(group);
    const anyClosing = group.find((x) => Boolean(x.included_in_stall_closing));
    result.push({
      ...canonical,
      ...(anyClosing
        ? {
            included_in_stall_closing: true,
            stall_closing_date: anyClosing.stall_closing_date || canonical.stall_closing_date,
          }
        : {}),
    });
  }
  return result;
}
