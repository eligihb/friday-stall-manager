/**
 * Helper יחיד לתאריך ושעה מקומיים באזור הזמן Asia/Jerusalem (YYYY-MM-DD + יום + שעה)
 * למניעת סטיות יום/שעה הנגרמות מ-toISOString().slice(0, 10) (UTC).
 */
export function toIsraelDateISO(date: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getIsraelTodayISO(): string {
  return toIsraelDateISO(new Date());
}

export function getIsraelNowParts(now: Date = new Date()): {
  date: string;
  weekday: number; // 0=Sun..6=Sat
  hour: number;
  minute: number;
} {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    const wdStr = parts.find((p) => p.type === 'weekday')?.value || 'Sun';
    const hour = Number(parts.find((p) => p.type === 'hour')?.value || '0');
    const minute = Number(parts.find((p) => p.type === 'minute')?.value || '0');
    const wdMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6,
    };
    return {
      date: `${y}-${m}-${d}`,
      weekday: wdMap[wdStr] ?? now.getDay(),
      hour,
      minute,
    };
  } catch {
    return {
      date: toIsraelDateISO(now),
      weekday: now.getDay(),
      hour: now.getHours(),
      minute: now.getMinutes(),
    };
  }
}

function shiftIsoDays(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + deltaDays, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

/**
 * האם עברנו את יום חמישי 06:00 בבוקר (שעון ישראל) שלפני יום השישי המבוקש
 * (מועד פתיחת יצירת הזמנות מתחדשות קבועות כגון יאיר שרפי).
 */
export function isAtOrAfterThursday0600Israel(fridayIso: string, now: Date = new Date()): boolean {
  if (!fridayIso || fridayIso.length < 10) return false;
  const thuIso = shiftIsoDays(fridayIso, -1);
  const il = getIsraelNowParts(now);
  if (il.date > thuIso) return true;
  if (il.date < thuIso) return false;
  return il.hour >= 6;
}

/**
 * האם עברנו את יום חמישי 00:00:00 (הלילה שבין רביעי לחמישי, שעון ישראל) שלפני יום השישי המבוקש.
 * עד יום רביעי 23:59:59 ניתן למחוק ולהפחית כמויות; החל מחמישי 00:00:00 ניתן להוסיף/להגדיל בלבד.
 */
export function isAtOrAfterThursdayMidnightIsrael(fridayIso: string, now: Date = new Date()): boolean {
  if (!fridayIso || fridayIso.length < 10) return false;
  const thuIso = shiftIsoDays(fridayIso, -1);
  const il = getIsraelNowParts(now);
  return il.date >= thuIso;
}

/**
 * האם עברנו את חצות הלילה שבין חמישי לשישי (00:00 שעון ישראל — כניסת יום שישי).
 */
export function isAtOrAfterFridayMidnightIsrael(fridayIso: string, now: Date = new Date()): boolean {
  if (!fridayIso || fridayIso.length < 10) return false;
  const il = getIsraelNowParts(now);
  return il.date >= fridayIso.slice(0, 10);
}
