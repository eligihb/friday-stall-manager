import React, { useState, useEffect, useCallback } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { FridayProvider } from './context/FridayContext';
import { ContactDrawerProvider } from './context/ContactDrawerContext';
import { ContactDrawer } from './components/ContactDrawer';
import { OrderSavedToastHost } from './components/OrderSavedToast';
import { UnifiedOrderFlow } from './components/UnifiedOrderFlow';
import { AuthScreen } from './components/AuthScreen';
import { ForcePasswordChangeScreen } from './components/ForcePasswordChangeScreen';
import { Layout, type AdminTab } from './components/Layout';
import { AdminDashboard } from './pages/AdminDashboard';
import { CustomerOrdersPage } from './pages/CustomerOrdersPage';
import { SupplierOrdersPage } from './pages/SupplierOrdersPage';
import { CharityOrdersPage } from './pages/CharityOrdersPage';
import { OrderPlanningPage } from './pages/OrderPlanningPage';
import { PastOrdersArchivePage } from './pages/PastOrdersArchivePage';
import { UsersPage } from './pages/UsersPage';
import { ProductsCatalog } from './pages/ProductsCatalog';
import { FinancePage } from './pages/FinancePage';
import { SettlementsPage } from './pages/SettlementsPage';
import { CashAndWastePage } from './pages/CashAndWastePage';
import { ProfitabilityInsightsPage } from './pages/ProfitabilityInsightsPage';
import { InsightsBriefingPage } from './pages/InsightsBriefingPage';
import { EliyahHandoffPage } from './pages/EliyahHandoffPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';
import { SupplierPortal } from './pages/SupplierPortal';
import { CustomerPortal } from './pages/CustomerPortal';
import { CustomerLivePortal } from './pages/CustomerLivePortal';
import { QuickApproveView } from './pages/QuickApproveView';
import { ApproveCancelView } from './pages/ApproveCancelView';
import { FlyerPage } from './pages/FlyerPage';
import { APP_BRAND_NAME } from './lib/version';
import { ROLE_LABELS } from './lib/format';
import { apiFetch } from './lib/api';
import { decodeOrderLinkPayload, persistImportedOrderBackup } from './lib/orderLinkCodec';
import { ensureWeeklyFridayBackup } from './lib/backupManager';
import {
  clearGuestSession,
  loadGuestSession,
  saveGuestSession,
  type GuestSession,
} from './lib/guestSession';

const VALID_TABS: AdminTab[] = [
  'dashboard',
  'customer-orders',
  'supplier-orders',
  'charity-orders',
  'order-planning',
  'archive',
  'users',
  'products',
  'flyer',
  'finance',
  'settlements',
  'cash-waste',
  'profitability',
  'insights-briefing',
  'eliyah-handoff',
  'reports',
  'settings',
];

function parseSpecialRoute(): {
  customerPortalId: number | null;
  supplierPortalId: number | null;
  quickApproveOrderId: number | null;
  approveCancelOrderId: number | null;
  directOrderId: number | null;
  encodedOrderData: string | null;
  isDigitalMenu: boolean;
} {
  const rawHash = window.location.hash.replace(/^#\/?/, '');
  const [hashPath, hashQuery] = rawHash.split('?');
  const hashParams = new URLSearchParams(hashQuery || '');
  const searchParams = new URLSearchParams(window.location.search);
  const encodedOrderData = hashParams.get('d') || searchParams.get('d') || null;

  if (hashPath === 'menu' || hashPath === 'order') {
    return {
      customerPortalId: null,
      supplierPortalId: null,
      quickApproveOrderId: null,
      approveCancelOrderId: null,
      directOrderId: null,
      encodedOrderData: null,
      isDigitalMenu: true,
    };
  }

  const queryCustomer = searchParams.get('customer');
  if (queryCustomer && /^\d+$/.test(queryCustomer)) {
    return {
      customerPortalId: Number(queryCustomer),
      supplierPortalId: null,
      quickApproveOrderId: null,
      approveCancelOrderId: null,
      directOrderId: null,
      encodedOrderData: null,
      isDigitalMenu: false,
    };
  }

  const cMatch = hashPath.match(/^c\/(\d+)/);
  if (cMatch) {
    return {
      customerPortalId: Number(cMatch[1]),
      supplierPortalId: null,
      quickApproveOrderId: null,
      approveCancelOrderId: null,
      directOrderId: null,
      encodedOrderData: null,
      isDigitalMenu: false,
    };
  }

  const sMatch = hashPath.match(/^s\/(\d+)/);
  if (sMatch) {
    return {
      customerPortalId: null,
      supplierPortalId: Number(sMatch[1]),
      quickApproveOrderId: null,
      approveCancelOrderId: null,
      directOrderId: null,
      encodedOrderData: null,
      isDigitalMenu: false,
    };
  }

  const approveMatch = hashPath.match(/^approve(?:-quick)?\/(\d+)/);
  if (approveMatch) {
    return {
      customerPortalId: null,
      supplierPortalId: null,
      quickApproveOrderId: Number(approveMatch[1]),
      approveCancelOrderId: null,
      directOrderId: null,
      encodedOrderData,
      isDigitalMenu: false,
    };
  }

  const cancelApproveMatch = hashPath.match(/^approve-cancel\/(\d+)/);
  if (cancelApproveMatch) {
    return {
      customerPortalId: null,
      supplierPortalId: null,
      quickApproveOrderId: null,
      approveCancelOrderId: Number(cancelApproveMatch[1]),
      directOrderId: null,
      encodedOrderData,
      isDigitalMenu: false,
    };
  }

  const orderMatch = hashPath.match(/^order\/(\d+)/);
  if (orderMatch) {
    return {
      customerPortalId: null,
      supplierPortalId: null,
      quickApproveOrderId: null,
      approveCancelOrderId: null,
      directOrderId: Number(orderMatch[1]),
      encodedOrderData,
      isDigitalMenu: false,
    };
  }

  return {
    customerPortalId: null,
    supplierPortalId: null,
    quickApproveOrderId: null,
    approveCancelOrderId: null,
    directOrderId: null,
    encodedOrderData: null,
    isDigitalMenu: false,
  };
}

function getTabFromHash(): AdminTab {
  const clean = window.location.hash.replace(/^#\/?/, '') as AdminTab;
  if (clean.startsWith('order/')) return 'customer-orders';
  return VALID_TABS.includes(clean) ? clean : 'dashboard';
}

function AppRouter() {
  const { user, realUser, impersonatedUser, stopImpersonation, loading } = useAuth();
  const [adminTab, setAdminTabState] = useState<AdminTab>(() => getTabFromHash());
  const [specialRoute, setSpecialRoute] = useState(() => parseSpecialRoute());
  const [guestSession, setGuestSession] = useState<GuestSession | null>(() => loadGuestSession());
  const [explicitCustomerId, setExplicitCustomerId] = useState<number | null>(() => {
    const initial = loadGuestSession();
    return initial && initial.customerId > 0 ? initial.customerId : null;
  });
  const [showGuestOrderWizard, setShowGuestOrderWizard] = useState(false);
  const [creatingTestOrder, setCreatingTestOrder] = useState(false);
  const [lastTestOrderId, setLastTestOrderId] = useState<number | null>(null);

  const setAdminTab = useCallback((tab: AdminTab) => {
    setAdminTabState(tab);
    const targetHash = `#/${tab}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    }
  }, []);

  useEffect(() => {
    // שמירה אוטומטית של נקודת שחזור שבועית בכל יום שישי (עד 12 גרסאות אחרונות)
    ensureWeeklyFridayBackup();

    const onHashChange = () => {
      setAdminTabState(getTabFromHash());
      setSpecialRoute(parseSpecialRoute());
    };
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted) {
        if (document.body) {
          document.body.style.overflow = '';
          document.body.style.pointerEvents = '';
        }
        try {
          const now = Date.now();
          const last = Number(window.sessionStorage.getItem('fsm_bfcache_reload_at') || '0');
          if (now - last > 3000) {
            window.sessionStorage.setItem('fsm_bfcache_reload_at', String(now));
            window.location.reload();
          }
        } catch {
          window.location.reload();
        }
      }
    };
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  // ייבוא אוטומטי של הזמנה מקישור #/order/:id?d=... למאגר המנהל אם אינה קיימת במכשיר
  useEffect(() => {
    if (specialRoute.directOrderId !== null && specialRoute.encodedOrderData) {
      const decoded = decodeOrderLinkPayload(specialRoute.encodedOrderData);
      if (decoded) {
        persistImportedOrderBackup(decoded, 'awaiting_approval');
        apiFetch('/api/public/import-order', {
          method: 'POST',
          body: JSON.stringify({
            id: decoded.id || specialRoute.directOrderId,
            recipient_name: decoded.n,
            phone: decoded.p,
            friday_date: decoded.f,
            total_amount: decoded.t,
            notes: decoded.nt || '',
            items: decoded.i,
            status: 'awaiting_approval',
          }),
        }).catch(() => {});
      }
    }
  }, [specialRoute.directOrderId, specialRoute.encodedOrderData]);

  // קישור הלקוחות (#/menu ו-#/order): למכשיר שכבר הזמין -> CustomerPortal (דף הבית הקבוע); למכשיר חדש -> אשף ההזמנה
  if (specialRoute.isDigitalMenu) {
    const resolveGuestCustomerId = (paramCustomerId?: number): number => {
      const direct = Number(paramCustomerId || 0);
      if (Number.isInteger(direct) && direct > 0) return direct;
      if (explicitCustomerId && explicitCustomerId > 0) return explicitCustomerId;
      if (guestSession && guestSession.customerId > 0) return guestSession.customerId;
      const stored = loadGuestSession();
      return stored && stored.customerId > 0 ? stored.customerId : 0;
    };

    const enterGuestPortalForCustomer = (paramCustomerId?: number) => {
      const cid = resolveGuestCustomerId(paramCustomerId);
      setShowGuestOrderWizard(false);
      if (cid > 0) {
        const nextSession: GuestSession =
          saveGuestSession({ customerId: cid }) || {
            customerId: cid,
            updatedAt: new Date().toISOString(),
          };
        setExplicitCustomerId(cid);
        setGuestSession(nextSession);
      }
    };

    if (guestSession && guestSession.customerId > 0 && !showGuestOrderWizard) {
      return (
        <CustomerPortal
          guestSession={guestSession}
          initialTab="my_orders"
          onUpdateGuestSession={(next) => {
            if (next && next.customerId > 0) {
              setExplicitCustomerId(next.customerId);
            }
            setGuestSession(next);
          }}
          onClearGuestSession={() => {
            clearGuestSession();
            setExplicitCustomerId(null);
            setGuestSession(null);
            setShowGuestOrderWizard(false);
          }}
        />
      );
    }
    return (
      <UnifiedOrderFlow
        open
        embedded
        mode="create"
        role="customer"
        hasExistingCustomerSession={Boolean(
          (guestSession && guestSession.customerId > 0) ||
            (explicitCustomerId && explicitCustomerId > 0)
        )}
        onClose={() => {
          enterGuestPortalForCustomer();
        }}
        onGuestOrderCreated={(info) => {
          const cid = Number(info.customerId || 0);
          if (cid > 0) {
            setExplicitCustomerId(cid);
            saveGuestSession({ customerId: cid });
          }
        }}
        onGoToMyOrders={(paramCustomerId) => {
          enterGuestPortalForCustomer(paramCustomerId);
        }}
      />
    );
  }

  // אישור מיידי מהיר ללא טעינת מסכי הניהול
  if (specialRoute.quickApproveOrderId !== null) {
    return (
      <QuickApproveView
        orderId={specialRoute.quickApproveOrderId}
        encodedData={specialRoute.encodedOrderData}
      />
    );
  }

  // אישור / דחיית בקשת ביטול הזמנה ע"י מנהל (#/approve-cancel/:id?d=...)
  if (specialRoute.approveCancelOrderId !== null) {
    return (
      <ApproveCancelView
        orderId={specialRoute.approveCancelOrderId}
        encodedData={specialRoute.encodedOrderData}
      />
    );
  }

  // אזור אישי חי ללקוח ללא סיסמה (#/c/:id או ?customer=:id)
  if (specialRoute.customerPortalId !== null) {
    return <CustomerLivePortal customerId={specialRoute.customerPortalId} />;
  }

  // מסך / קישור כרטסת ספק משותף ללא חשיפת מחירי עלות (#/s/:id)
  if (specialRoute.supplierPortalId !== null) {
    return <SupplierPortal supplierId={specialRoute.supplierPortalId} />;
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF6F0] flex items-center justify-center">
        <div className="text-center">
          <div className="w-10 h-10 border-4 border-[#C85A17] border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-3 text-sm font-bold text-slate-600">טוען את {APP_BRAND_NAME}...</p>
        </div>
      </div>
    );
  }

  // הקישור הרגיל (/) וכל נתיב פנימי ללא התחברות מציגים אך ורק את מסך הכניסה הנקי לרשומים בלבד
  if (!user) {
    return <AuthScreen />;
  }

  // חסימת כניסה חובה עד להחלפת סיסמת ברירת מחדל (כולל ברענון דף / Session)
  if (user.mustChangePassword) {
    return <ForcePasswordChangeScreen />;
  }

  const handleExitImpersonation = () => {
    setLastTestOrderId(null);
    stopImpersonation();
    setAdminTab('settings');
  };

  const handleCreateTestOrder = async () => {
    setCreatingTestOrder(true);
    try {
      const res = await apiFetch<{ id: number }>('/api/test-orders', {
        method: 'POST',
        body: JSON.stringify({ quantity: 2 }),
      });
      setLastTestOrderId(res.id);
    } catch {
      // ignore
    } finally {
      setCreatingTestOrder(false);
    }
  };

  const handleDeleteLastTestOrder = async () => {
    if (!lastTestOrderId) return;
    await apiFetch(`/api/test-orders/${lastTestOrderId}`, { method: 'DELETE' }).catch(() => {});
    setLastTestOrderId(null);
  };

  const canUseTestOrder = Boolean(
    realUser && (Number(realUser.id) === 1 || Number(realUser.id) === 2)
  );

  const impersonationBanner = impersonatedUser ? (
    <div
      dir="rtl"
      className="sticky top-0 z-50 bg-indigo-950 text-white px-3 py-2 flex items-center justify-between gap-2 text-xs shadow-md border-b border-indigo-700 flex-wrap"
    >
      <div className="font-extrabold truncate flex items-center gap-1.5 min-w-0">
        <span>👁️</span>
        <span className="truncate">
          צופה כ: {impersonatedUser.name} ({ROLE_LABELS[impersonatedUser.role] || impersonatedUser.role})
        </span>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {canUseTestOrder && (
          <>
            {lastTestOrderId && (
              <button
                type="button"
                onClick={() => void handleDeleteLastTestOrder()}
                title={`מחק הזמנת בדיקה #${lastTestOrderId}`}
                className="px-2 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-extrabold shrink-0"
              >
                🗑️ #{lastTestOrderId}
              </button>
            )}
            <button
              type="button"
              disabled={creatingTestOrder}
              onClick={() => void handleCreateTestOrder()}
              title="צור הזמנת בדיקה (דמה) מוחרגת מדוחות וכספים"
              className="px-2.5 py-1 rounded-lg bg-fuchsia-700 hover:bg-fuchsia-600 disabled:opacity-60 text-white text-[11px] font-extrabold shrink-0 transition-colors"
            >
              {creatingTestOrder ? '⏳ בדיקה...' : '🧪 בדיקה (דמה)'}
            </button>
          </>
        )}
        <button
          type="button"
          onClick={handleExitImpersonation}
          className="px-3 py-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold shrink-0 transition-colors"
        >
          חזור למנהל
        </button>
      </div>
    </div>
  ) : null;

  // פורטל ספק עצמאי ומופרד לגמרי (#/vendor או התחברות ספק) — ללא תפריטי ניהול
  if (user.role === 'supplier') {
    return (
      <>
        {impersonationBanner}
        <div className="min-h-screen bg-[#FAF6F0] p-3.5">
          <SupplierPortal />
        </div>
      </>
    );
  }

  return (
    <>
      {impersonationBanner}
      <Layout activeTab={adminTab} onSelectTab={setAdminTab}>
      {user.role === 'admin' || user.role === 'staff' ? (
        <>
          {adminTab === 'dashboard' && <AdminDashboard onNavigate={setAdminTab} />}
          {adminTab === 'customer-orders' && <CustomerOrdersPage />}
          {adminTab === 'supplier-orders' && <SupplierOrdersPage />}
          {adminTab === 'charity-orders' && <CharityOrdersPage />}
          {adminTab === 'order-planning' && <OrderPlanningPage />}
          {adminTab === 'archive' && <PastOrdersArchivePage />}
          {adminTab === 'users' && <UsersPage />}
          {adminTab === 'products' && <ProductsCatalog />}
          {adminTab === 'flyer' && <FlyerPage />}
          {adminTab === 'finance' && <FinancePage viewMode="journal" />}
          {adminTab === 'settlements' && <SettlementsPage />}
          {adminTab === 'cash-waste' && <CashAndWastePage />}
          {adminTab === 'profitability' && <ProfitabilityInsightsPage />}
          {adminTab === 'insights-briefing' && <InsightsBriefingPage />}
          {adminTab === 'eliyah-handoff' && <EliyahHandoffPage onNavigate={setAdminTab} />}
          {adminTab === 'reports' && (
            <div className="space-y-8">
              <FinancePage viewMode="analytics" />
              <ReportsPage />
            </div>
          )}
          {adminTab === 'settings' && <SettingsPage />}
        </>
      ) : (
        <CustomerPortal />
      )}
      </Layout>
    </>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <FridayProvider>
        <ContactDrawerProvider>
          <AppRouter />
          <ContactDrawer />
          <OrderSavedToastHost />
        </ContactDrawerProvider>
      </FridayProvider>
    </AuthProvider>
  );
}
