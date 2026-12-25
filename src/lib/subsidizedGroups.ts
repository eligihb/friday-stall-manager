import { scheduleCloudPush } from './supabaseSync';
import {
  formatPackageContentsText,
  loadRecurringTemplates,
  parseKollelNamesLines,
  parsePackageContentsText,
  saveRecurringTemplates,
  type RecurringSubsidizedTemplate,
} from './subsidizedRecurring';

export type GroupPricingMode = 'cost' | 'subsidized' | 'custom';

export const GROUP_PRICING_LABELS: Record<GroupPricingMode, string> = {
  cost: 'מחיר עלות',
  subsidized: 'מסובסד',
  custom: 'מחיר אחר',
};

export interface SubsidizedSlot {
  /** מספר משבצת קבוע 1..quota */
  slotNumber: number;
  /** שם המקבל — ריק אומר מספור אוטומטי 001, 002... */
  name: string;
  /** תכולה חריגה למשבצת (אופציונלי; ריק = תכולת הקבוצה) */
  overrideText?: string;
  skipThisWeek?: boolean;
}

export interface SubsidizedPackageGroup {
  id: string;
  payerId: number | null;
  payerName: string;
  groupName: string;
  pricingMode: GroupPricingMode;
  customPricePerPackage?: number;
  packageText: string;
  /** מכסה קשיחה — לעולם לא נוספות משבצות מעבר למספר זה אלא בשינוי מפורש */
  quota: number;
  slots: SubsidizedSlot[];
  isRecurring: boolean;
}

export const SUBSIDIZED_GROUPS_KEY = 'fsm_subsidized_groups_v1';

export function formatSlotCode(slotNumber: number): string {
  return String(Math.max(1, slotNumber)).padStart(3, '0');
}

export function getSlotDisplayName(slot: SubsidizedSlot): string {
  const trimmed = (slot.name || '').trim();
  return trimmed || formatSlotCode(slot.slotNumber);
}

/** שומר תמיד על כמות משבצות זהה בדיוק ל-quota (001..quota) */
export function resizeGroupSlots(slots: SubsidizedSlot[], quota: number): SubsidizedSlot[] {
  const safeQuota = Math.max(0, Math.min(100, Math.floor(quota || 0)));
  const out: SubsidizedSlot[] = [];
  for (let i = 0; i < safeQuota; i += 1) {
    const existing = slots[i];
    out.push({
      slotNumber: i + 1,
      name: existing?.name || '',
      overrideText: existing?.overrideText || '',
      skipThisWeek: Boolean(existing?.skipThisWeek),
    });
  }
  return out;
}

/**
 * כלל ברזל — מכסה קשיחה:
 * הדבקת/טעינת שמות ממלאת רק את המשבצות הקיימות (001..N) ומשאירה את השאר ממוספרות.
 * לעולם אינה מגדילה את quota ואינה יוצרת הזמנות מעבר למכסה!
 */
export function applyNamesToFixedSlots(
  group: SubsidizedPackageGroup,
  rawNames: string
): { group: SubsidizedPackageGroup; filledCount: number; ignoredOverflow: number } {
  const payerNorm = group.payerName.trim();
  const parsed = parseKollelNamesLines(rawNames).filter((n) => n.trim() !== payerNorm);
  const fixedSlots = resizeGroupSlots(group.slots, group.quota);

  const nextSlots: SubsidizedSlot[] = fixedSlots.map((slot, idx) => ({
    ...slot,
    // אם יש שם תואם למשבצת — ממלאים; אחרת משאירים ריק (מוצג כ-001..010)
    name: idx < parsed.length ? parsed[idx] : '',
  }));

  return {
    group: {
      ...group,
      slots: nextSlots,
    },
    filledCount: Math.min(parsed.length, group.quota),
    ignoredOverflow: Math.max(0, parsed.length - group.quota),
  };
}

/** בניית קבוצות ראשונית תואמת לאחור מתוך התבניות הקיימות (ללא מחיקת נתונים) */
function bootstrapGroupsFromLegacyTemplates(): SubsidizedPackageGroup[] {
  const legacy = loadRecurringTemplates().filter((t) => (t.orderKind || 'subsidized') === 'subsidized');
  if (legacy.length === 0) return [];

  const byKey = new Map<string, RecurringSubsidizedTemplate[]>();
  for (const t of legacy) {
    const payer = (t.payerName || 'יאיר שרפי').trim();
    const grpKey = `${payer}::${t.group}`;
    const arr = byKey.get(grpKey) || [];
    arr.push(t);
    byKey.set(grpKey, arr);
  }

  const result: SubsidizedPackageGroup[] = [];
  for (const [key, list] of byKey.entries()) {
    const [payerName, grpType] = key.split('::');
    const baseItemsText = formatPackageContentsText(list[0]?.defaultItems || []) || '5 סאלוף, 5 לחוח';
    const slots: SubsidizedSlot[] = list.map((t, idx) => {
      const code = formatSlotCode(idx + 1);
      const tText = formatPackageContentsText(t.defaultItems || []);
      return {
        slotNumber: idx + 1,
        name: t.recipientName.trim() === code ? '' : t.recipientName.trim(),
        overrideText: tText && tText !== baseItemsText ? tText : '',
        skipThisWeek: !t.isActive,
      };
    });
    result.push({
      id: `grp-${payerName.replace(/\s+/g, '-')}-${grpType}`,
      payerId: null,
      payerName,
      groupName: grpType === 'family' ? 'משפחות' : 'כולל (מארזים קבועים)',
      pricingMode: 'cost',
      packageText: baseItemsText,
      quota: slots.length,
      slots: resizeGroupSlots(slots, slots.length),
      isRecurring: true,
    });
  }
  return result;
}

export function loadSubsidizedGroups(): SubsidizedPackageGroup[] {
  try {
    const raw = localStorage.getItem(SUBSIDIZED_GROUPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((g: Partial<SubsidizedPackageGroup>, idx: number) => {
          const quota = Math.max(0, Math.floor(Number(g.quota) || (g.slots?.length ?? 0)));
          return {
            id: g.id || `grp-${idx}`,
            payerId: g.payerId ?? null,
            payerName: String(g.payerName || 'יאיר שרפי').trim(),
            groupName: String(g.groupName || `קבוצה ${idx + 1}`).trim(),
            pricingMode:
              g.pricingMode === 'subsidized' || g.pricingMode === 'custom' ? g.pricingMode : 'cost',
            customPricePerPackage:
              g.customPricePerPackage !== undefined ? Number(g.customPricePerPackage) : undefined,
            packageText: String(g.packageText || '5 סאלוף, 5 לחוח'),
            quota,
            slots: resizeGroupSlots(Array.isArray(g.slots) ? g.slots : [], quota),
            isRecurring: g.isRecurring !== false,
          };
        });
      }
    }
  } catch {
    // ignore
  }
  const bootstrapped = bootstrapGroupsFromLegacyTemplates();
  saveSubsidizedGroups(bootstrapped, false);
  return bootstrapped;
}

export function saveSubsidizedGroups(groups: SubsidizedPackageGroup[], syncCloud = true): void {
  try {
    localStorage.setItem(SUBSIDIZED_GROUPS_KEY, JSON.stringify(groups));
    if (syncCloud) scheduleCloudPush();
  } catch {
    // ignore
  }
}

/** סנכרון תואם-לאחור אל רשימת התבניות הקבועות כדי שאישור שבועי ודוחות קיימים יישארו מעודכנים */
export function syncGroupsToLegacyTemplates(groups: SubsidizedPackageGroup[]): void {
  const existing = loadRecurringTemplates();
  const regularOnly = existing.filter((t) => t.orderKind === 'regular');
  const generated: RecurringSubsidizedTemplate[] = [];

  for (const g of groups) {
    const baseItems = parsePackageContentsText(g.packageText);
    const fixedSlots = resizeGroupSlots(g.slots, g.quota);
    for (const slot of fixedSlots) {
      const displayName = getSlotDisplayName(slot);
      if (displayName === g.payerName.trim()) continue;
      const rowItems = slot.overrideText?.trim()
        ? parsePackageContentsText(slot.overrideText)
        : baseItems;
      generated.push({
        id: `${g.id}::slot-${formatSlotCode(slot.slotNumber)}`,
        recipientName: displayName,
        group: g.groupName.includes('משפח') ? 'family' : 'kollel',
        payerName: g.payerName.trim(),
        isRecurring: g.isRecurring,
        isActive: !slot.skipThisWeek,
        billingCycle: 'monthly',
        frequency: 'weekly',
        orderKind: 'subsidized',
        defaultItems: rowItems.length > 0 ? rowItems : baseItems,
      });
    }
  }

  saveRecurringTemplates([...regularOnly, ...generated], true);
}
