import type { AdminProduct } from '../types';
import type { RecurringSubsidizedTemplate } from './subsidizedRecurring';

export interface ParsedFreeTextItem {
  productId: number;
  productName: string;
  quantity: number;
  rawLine: string;
}

export interface ParsedFreeTextOrder {
  rawName: string;
  recipientName: string;
  payerName: string;
  matchedTemplateId: string | null;
  isMatched: boolean;
  items: ParsedFreeTextItem[];
  unrecognizedLines: string[];
}

function normalizeHebrew(str: string): string {
  return String(str || '')
    .toLowerCase()
    .replace(/['"׳״`´]/g, '')
    .replace(/[-–—_.,:;()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PRODUCT_ALIAS_RULES: Array<{ canonical: string; patterns: string[] }> = [
  {
    canonical: 'פיתה זעתר',
    patterns: [
      'שלישיות זעתר',
      'שלישיית זעתר',
      'שלישית זעתר',
      'שלישיות זעטר',
      'פיתה זעתר',
      'פיתות זעתר',
      'פיתת זעתר',
      'מארז זעתר',
      'זעתר',
    ],
  },
  {
    canonical: "פיתה פלאפל 10 יח'",
    patterns: ['פיתה פלאפל', 'פיתות פלאפל', 'פלאפל', 'פיתה פלפל', 'פיתות פלפל'],
  },
  {
    canonical: 'פרנה גדולה',
    patterns: ['פרנה גדולה', 'פרנות גדולות', 'פרנה גדול', 'פרנות גדול'],
  },
  {
    canonical: 'פרנה',
    patterns: ['פרנה קטנה', 'פרנות קטנות', 'פרנה קטן', 'פרנות', 'פרנה'],
  },
  {
    canonical: "ג'חנון",
    patterns: ['גחנונים', 'גחנון', 'גחנון ביתי', 'גחנונים ביתיים'],
  },
  {
    canonical: 'סאלוף',
    patterns: ['סאלופים', 'סלופים', 'סאלוף', 'סלוף'],
  },
  {
    canonical: 'לחוח',
    patterns: ['לחוחים', 'לחוח', 'לחוך'],
  },
  {
    canonical: 'לאפה',
    patterns: ['לאפות', 'לפות', 'לאפה', 'לפה'],
  },
  {
    canonical: 'קובנית',
    patterns: ['קובניות', 'כובניות', 'קובנית', 'כובנית'],
  },
  {
    canonical: 'קובנה',
    patterns: ['קובנות', 'קובנה'],
  },
  {
    canonical: 'זלביה',
    patterns: ['זלביות', 'זלביה', 'זלאביה', 'זלאביות'],
  },
  {
    canonical: 'סחוג',
    patterns: ['סחוגים', 'סחוג', 'זחוג'],
  },
  {
    canonical: "חילבה 500 ג'",
    patterns: ['חילבה 500', 'חילבה חצי קילו', 'חילבה גדולה', 'חילבה גדול', 'חלבה 500'],
  },
  {
    canonical: "חילבה 250 ג'",
    patterns: ['חילבה 250', 'חילבה רבע', 'חילבה קטנה', 'חילבה קטן', 'חילבה', 'חלבה'],
  },
];

export function matchProductFromText(
  rawText: string,
  products: AdminProduct[]
): AdminProduct | null {
  const norm = normalizeHebrew(rawText);
  if (!norm) return null;

  // 1. התאמה לפי טבלת כינויים (Alias Rules) — מהספציפי לכללי
  for (const rule of PRODUCT_ALIAS_RULES) {
    for (const pat of rule.patterns) {
      const nPat = normalizeHebrew(pat);
      if (norm === nPat || norm.includes(nPat)) {
        const targetNorm = normalizeHebrew(rule.canonical);
        const found =
          products.find((p) => normalizeHebrew(p.name) === targetNorm) ||
          products.find((p) => normalizeHebrew(p.name).includes(targetNorm));
        if (found) return found;
      }
    }
  }

  // 2. התאמה ישירה או חלקית מול המחירון החי
  const exact = products.find((p) => normalizeHebrew(p.name) === norm);
  if (exact) return exact;

  const partial = products.find((p) => {
    const pn = normalizeHebrew(p.name);
    return pn.includes(norm) || norm.includes(pn);
  });
  if (partial) return partial;

  return null;
}

function isIgnoredLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^[-=_*•·\s\d.,₪]+$/.test(trimmed)) return true;
  const norm = normalizeHebrew(trimmed);
  if (
    /^(סהכ|סה כ|סך הכל|סך הכול|לתשלום|יתרה|מזומן|ביט|פייבוקס|העברה|שח|ש ח|תאריך|יום שישי)/.test(
      norm
    )
  ) {
    return true;
  }
  return false;
}

/**
 * מנסה לפרק שורת פריט: מתעלם אוטומטית ממחיר/סכום בסוף השורה, ממילים כמו ש"ח/₪,
 * ומזהה כמות + מוצר מהמחירון.
 */
function tryParseItemLine(
  line: string,
  products: AdminProduct[]
): ParsedFreeTextItem | null {
  // ניקוי תבליטים בתחילת השורה ומילות מטבע/מחיר בסופה
  let cleaned = line
    .trim()
    .replace(/^[•·\-*–—]+\s*/, '')
    .replace(/[₪]/g, ' ')
    .replace(/\b(ש["״']?ח|שקל|שקלים|שח)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  // דפוס א': כמות בתחילת השורה — למשל "5 סאלוף 25" או "2 × שלישיות זעתר 20" או "4 גחנונים"
  const leadingMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*(?:[xX×*]|יח['׳"]?)?\s+(.+)$/);
  if (leadingMatch) {
    const qty = Math.round(Number(leadingMatch[1]));
    let rest = leadingMatch[2].trim();
    // הסרת מחיר מספרי מיותר בסוף השורה (למשל "סאלוף 25" -> "סאלוף"), תוך שמירה על "250"/"500"/"10 יח'"
    rest = rest.replace(/\s+\d+(?:\.\d+)?\s*$/, (m) => {
      const num = m.trim();
      if (num === '250' || num === '500') return m;
      return '';
    }).trim();

    const prod = matchProductFromText(rest, products);
    if (prod && qty > 0) {
      return {
        productId: prod.id,
        productName: prod.name,
        quantity: qty,
        rawLine: line.trim(),
      };
    }
  }

  // דפוס ב': מוצר ואז כמות (ואולי מחיר בסוף) — למשל "סאלוף 5 25" או "סאלוף - 5"
  const trailingTwoNums = cleaned.match(/^(.+?)\s*[-:×xX*]?\s*(\d+)\s+(\d+(?:\.\d+)?)$/);
  if (trailingTwoNums) {
    const namePart = trailingTwoNums[1].trim();
    const qty = Math.round(Number(trailingTwoNums[2]));
    const prod = matchProductFromText(namePart, products);
    if (prod && qty > 0 && qty <= 200) {
      return {
        productId: prod.id,
        productName: prod.name,
        quantity: qty,
        rawLine: line.trim(),
      };
    }
  }

  const trailingOneNum = cleaned.match(/^(.+?)\s*[-:×xX*]?\s*(\d+)$/);
  if (trailingOneNum) {
    const namePart = trailingOneNum[1].trim();
    const qty = Math.round(Number(trailingOneNum[2]));
    const prod = matchProductFromText(namePart, products);
    if (prod && qty > 0 && qty <= 200) {
      return {
        productId: prod.id,
        productName: prod.name,
        quantity: qty,
        rawLine: line.trim(),
      };
    }
  }

  return null;
}

/**
 * התאמת שם אדם בצורה גמישה (Fuzzy Match) מול תבניות הכולל והמשפחות הקיימות
 */
function matchRecipientName(
  rawName: string,
  templates: RecurringSubsidizedTemplate[]
): { recipientName: string; payerName: string; templateId: string | null; isMatched: boolean } {
  const cleanDisplay = rawName
    .trim()
    .replace(/^\d+[.)\-:\s]+/, '')
    .replace(/[:\-–—]+$/, '')
    .trim();

  const normInput = normalizeHebrew(cleanDisplay)
    .replace(/^(משפחת|משפ|הרב|ר)\s+/, '')
    .trim();

  if (!normInput) {
    return {
      recipientName: cleanDisplay || rawName.trim(),
      payerName: 'כולל',
      templateId: null,
      isMatched: false,
    };
  }

  const inputTokens = normInput.split(' ').filter((w) => w.length >= 2);

  let bestTemplate: RecurringSubsidizedTemplate | null = null;
  let bestScore = 0;

  for (const tpl of templates) {
    const normTpl = normalizeHebrew(tpl.recipientName);
    if (normTpl === normInput) {
      return {
        recipientName: tpl.recipientName,
        payerName: tpl.payerName,
        templateId: tpl.id,
        isMatched: true,
      };
    }
    if (normTpl.includes(normInput) || normInput.includes(normTpl)) {
      const score = 100;
      if (score > bestScore) {
        bestScore = score;
        bestTemplate = tpl;
      }
      continue;
    }

    const tplTokens = normTpl.split(' ').filter((w) => w.length >= 2);
    let overlap = 0;
    for (const it of inputTokens) {
      if (tplTokens.some((tt) => tt === it || (it.length >= 3 && (tt.includes(it) || it.includes(tt))))) {
        overlap += 1;
      }
    }
    if (overlap > 0) {
      const score = (overlap / Math.max(1, Math.min(inputTokens.length, tplTokens.length))) * 80 + overlap * 5;
      if (score > bestScore && (overlap >= 2 || (inputTokens.length === 1 && overlap === 1 && normInput.length >= 4))) {
        bestScore = score;
        bestTemplate = tpl;
      }
    }
  }

  if (bestTemplate && bestScore >= 60) {
    return {
      recipientName: bestTemplate.recipientName,
      payerName: bestTemplate.payerName,
      templateId: bestTemplate.id,
      isMatched: true,
    };
  }

  return {
    recipientName: cleanDisplay || rawName.trim(),
    payerName: 'כולל',
    templateId: null,
    isMatched: false,
  };
}

export function parseFreeTextSubsidizedList(
  rawText: string,
  products: AdminProduct[],
  templates: RecurringSubsidizedTemplate[]
): ParsedFreeTextOrder[] {
  const lines = rawText.split(/\r?\n/);
  const result: ParsedFreeTextOrder[] = [];
  let current: ParsedFreeTextOrder | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || isIgnoredLine(line)) continue;

    // האם זו שורת פריט?
    const parsedItem = tryParseItemLine(line, products);
    if (parsedItem) {
      if (!current) {
        current = {
          rawName: 'הזמנה כללית',
          recipientName: 'הזמנה כללית',
          payerName: 'כולל',
          matchedTemplateId: null,
          isMatched: false,
          items: [],
          unrecognizedLines: [],
        };
        result.push(current);
      }
      const existing = current.items.find((i) => i.productId === parsedItem.productId);
      if (existing) {
        existing.quantity += parsedItem.quantity;
      } else {
        current.items.push(parsedItem);
      }
      continue;
    }

    // בדיקה אם השורה נראית כמו שם אדם (מכילה אותיות בעברית, ללא מחירים בלבד)
    const hasHebrew = /[\u0590-\u05FF]/.test(line);
    const cleanedCandidate = line.replace(/\s+\d+(?:\.\d+)?\s*(?:ש["״']?ח|₪)?\s*$/, '').trim();
    if (hasHebrew && cleanedCandidate.length >= 2) {
      const matched = matchRecipientName(cleanedCandidate, templates);
      // אם יש כבר רשומה לאותו אדם באותה הדבקה — נמזג אליה
      const existingPerson = result.find((r) => r.recipientName === matched.recipientName);
      if (existingPerson) {
        current = existingPerson;
      } else {
        current = {
          rawName: line,
          recipientName: matched.recipientName,
          payerName: matched.payerName,
          matchedTemplateId: matched.templateId,
          isMatched: matched.isMatched,
          items: [],
          unrecognizedLines: [],
        };
        result.push(current);
      }
    } else if (current) {
      current.unrecognizedLines.push(line);
    }
  }

  return result.filter((entry) => entry.items.length > 0 || entry.unrecognizedLines.length > 0);
}
