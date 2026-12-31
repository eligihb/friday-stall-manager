import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { getActiveWeekRange, type ActiveWeekRange } from '../lib/format';
import {
  ensureVisibilityFocusSyncListeners,
  subscribeCloudDataUpdated,
  syncWithCloudOnStartupOrPoll,
} from '../lib/supabaseSync';
import { autoGenerateRecurringOrdersForThursday0600 } from '../lib/payerRecurring';

interface FridayContextValue {
  fridayDate: string;
  setFridayDate: (date: string) => void;
  activeWeekRange: ActiveWeekRange;
  refreshTick: number;
  triggerRefresh: () => void;
}

const FridayContext = createContext<FridayContextValue | null>(null);

export function FridayProvider({ children }: { children: React.ReactNode }) {
  const [activeWeekRange, setActiveWeekRange] = useState<ActiveWeekRange>(() =>
    getActiveWeekRange()
  );
  const [fridayDate, setFridayDate] = useState(() => getActiveWeekRange().fridayDate);
  const [refreshTick, setRefreshTick] = useState(0);
  const startupSyncedRef = useRef(false);

  const triggerRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  useEffect(() => {
    // סנכרון ראשוני חד-פעמי בלבד בעליית האפליקציה (עם useRef למניעת הרצה כפולה)
    if (!startupSyncedRef.current) {
      startupSyncedRef.current = true;
      void syncWithCloudOnStartupOrPoll(false).finally(() => {
        const curFri = getActiveWeekRange().fridayDate;
        void autoGenerateRecurringOrdersForThursday0600(curFri).then((r) => {
          if (r.created > 0) setRefreshTick((t) => t + 1);
        });
      });
    }

    const unsubscribe = subscribeCloudDataUpdated(() => {
      setRefreshTick((t) => t + 1);
    });

    // רענון שקט מהענן בחזרה ללשונית/אפליקציה דרך מאזין יחיד מאוחד (ללא כפילות עם Layout)
    const detachVisibility = ensureVisibilityFocusSyncListeners();

    // בדיקה תקופתית למעבר אוטומטי לשבוע חדש במוצאי שבת 21:00 + יצירת הזמנות מתחדשות בחמישי 06:00
    const timer = window.setInterval(() => {
      const nextRange = getActiveWeekRange();
      setActiveWeekRange((prev) => {
        if (prev.fridayDate !== nextRange.fridayDate) {
          setFridayDate((cur) => (cur === prev.fridayDate ? nextRange.fridayDate : cur));
          return nextRange;
        }
        return prev;
      });
      void autoGenerateRecurringOrdersForThursday0600(nextRange.fridayDate).then((r) => {
        if (r.created > 0) setRefreshTick((t) => t + 1);
      });
    }, 60000);

    return () => {
      unsubscribe();
      detachVisibility();
      window.clearInterval(timer);
    };
  }, []);

  return (
    <FridayContext.Provider
      value={{ fridayDate, setFridayDate, activeWeekRange, refreshTick, triggerRefresh }}
    >
      {children}
    </FridayContext.Provider>
  );
}

export function useFriday() {
  const ctx = useContext(FridayContext);
  if (!ctx) throw new Error('useFriday must be used inside FridayProvider');
  return ctx;
}
