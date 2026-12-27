export interface PrintReportPayload {
  title: string;
  periodLabel: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  summaryRow?: Array<string | number>;
  extraNote?: string;
}

function escapeHtml(val: string | number): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * הדפסה נקייה באמצעות iframe נסתר ישירות תחת document.body.
 * פותר לחלוטין בעיית דפים לבנים ריקים באנדרואיד/מובייל (בגלל position:fixed / overflow:hidden במודאלים).
 */
export function printHtmlReport(payload: PrintReportPayload): void {
  if (typeof document === 'undefined') return;

  const { title, periodLabel, headers, rows, summaryRow, extraNote } = payload;

  const theadHtml = headers
    .map((h) => `<th>${escapeHtml(h)}</th>`)
    .join('');

  const tbodyHtml = rows
    .map(
      (r) =>
        `<tr>${r.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`
    )
    .join('');

  const tfootHtml = summaryRow
    ? `<tfoot><tr>${summaryRow.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr></tfoot>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { margin: 14mm; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      direction: rtl;
      color: #0f172a;
      background: #ffffff;
      margin: 0;
      padding: 12px;
      font-size: 12px;
      line-height: 1.45;
    }
    .header {
      border-bottom: 2px solid #1e242b;
      padding-bottom: 8px;
      margin-bottom: 14px;
    }
    .header h1 {
      margin: 0 0 4px 0;
      font-size: 18px;
      font-weight: 800;
    }
    .header .period {
      font-size: 12px;
      color: #475569;
      font-weight: 700;
    }
    .note {
      margin-bottom: 10px;
      font-size: 11px;
      color: #334155;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 6px 8px;
      text-align: right;
      vertical-align: top;
    }
    thead th {
      background: #f1f5f9;
      font-weight: 800;
      color: #0f172a;
    }
    tfoot td {
      background: #f8fafc;
      font-weight: 800;
      border-top: 2px solid #1e242b;
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>${escapeHtml(title)}</h1>
    <div class="period">${escapeHtml(periodLabel)}</div>
  </div>
  ${extraNote ? `<div class="note">${escapeHtml(extraNote)}</div>` : ''}
  <table>
    <thead><tr>${theadHtml}</tr></thead>
    <tbody>${tbodyHtml}</tbody>
    ${tfootHtml}
  </table>
</body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.position = 'absolute';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  document.body.appendChild(iframe);

  const cleanup = () => {
    try {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    } catch {
      // ignore
    }
  };

  const doc = iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    cleanup();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const win = iframe.contentWindow;
  let printed = false;
  const triggerPrint = () => {
    if (printed) return;
    printed = true;
    try {
      win.focus();
      win.print();
    } catch {
      // ignore
    }
    window.setTimeout(cleanup, 1500);
  };

  win.onafterprint = cleanup;
  window.setTimeout(triggerPrint, 120);
}
