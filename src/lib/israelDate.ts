/**
 * Helper יחיד לתאריך מקומי באזור הזמן Asia/Jerusalem (YYYY-MM-DD)
 * למניעת סטיות יום בשעות הלילה המאוחרות הנגרמות מ-toISOString().slice(0, 10) (UTC).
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
