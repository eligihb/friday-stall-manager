import React, { useEffect, useMemo, useState } from 'react';
import { Flame, Share2, Link2, Check, Printer } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel } from '../lib/format';
import { buildClassicMenuRows } from '../lib/classicMenuFormat';
import { useFriday } from '../context/FridayContext';
import { buildDigitalMenuUrl } from '../lib/whatsappFormat';
import { isProductVisibleToCustomers, loadStorefrontConfig } from '../lib/storefrontConfig';
import { WhatsAppShareModal } from '../components/WhatsAppShareModal';
import type { AdminProduct, BusinessSettings } from '../types';

export function FlyerPage() {
  const { fridayDate, refreshTick } = useFriday();
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [settings, setSettings] = useState<BusinessSettings | undefined>(undefined);
  const [storefrontCfg, setStorefrontCfg] = useState(() => loadStorefrontConfig());
  const [copiedLink, setCopiedLink] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const loadLiveCatalog = () => {
      setStorefrontCfg(loadStorefrontConfig());
      Promise.all([
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ settings: BusinessSettings }>('/api/settings'),
      ])
        .then(([pRes, sRes]) => {
          if (!active) return;
          setProducts(pRes.products || []);
          setSettings(sRes.settings);
        })
        .catch(() => {});
    };
    loadLiveCatalog();
    window.addEventListener('fsm-cloud-data-updated', loadLiveCatalog);
    return () => {
      active = false;
      window.removeEventListener('fsm-cloud-data-updated', loadLiveCatalog);
    };
  }, [refreshTick]);

  const visibleProducts = useMemo(
    () =>
      products.filter(
        (p) => p.is_active && isProductVisibleToCustomers(p.id, storefrontCfg)
      ),
    [products, storefrontCfg]
  );

  const bizName = settings?.business_name || 'דוכן שישי תימני';
  const menuUrl = buildDigitalMenuUrl();
  const classicRows = useMemo(() => buildClassicMenuRows(visibleProducts), [visibleProducts]);

  const handleCopyLink = async () => {
    await navigator.clipboard.writeText(menuUrl).catch(() => {});
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  return (
    <div className="max-w-lg mx-auto space-y-4">
      {/* סרגל פעולות בראש המסך (נוח למובייל) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2 print:hidden">
        <button
          type="button"
          onClick={() => setShareModalOpen(true)}
          className="w-full min-h-[46px] py-2.5 px-4 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-sm active:scale-[0.99]"
        >
          <Share2 className="w-4 h-4" />
          <span>שתף לוואטסאפ</span>
        </button>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleCopyLink}
            className="py-2.5 px-3 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-[#8A330B] font-extrabold text-xs flex items-center justify-center gap-1.5"
          >
            {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Link2 className="w-3.5 h-3.5" />}
            <span>{copiedLink ? 'הועתק ✓' : 'העתק קישור'}</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="py-2.5 px-3 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white font-extrabold text-xs flex items-center justify-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>הדפסת מחירון</span>
          </button>
        </div>
      </div>

      {/* כרטיס המחירון המעוצב ב-4 עמודות קבועות: מוצר | יח' | מארז | הזמנה מוקדמת */}
      <div className="rounded-3xl overflow-hidden border border-[#D9B68C] bg-[#FAF3E8]">
        <div className="px-5 py-5 text-center text-white bg-[#2B1B12] space-y-2">
          <div className="w-10 h-10 mx-auto rounded-xl bg-[#C85A17] flex items-center justify-center">
            <Flame className="w-5 h-5 text-white" />
          </div>
          <h2 className="font-serif text-2xl font-extrabold text-amber-50 leading-tight">{bizName}</h2>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] font-bold text-amber-100">
            <span>מחירון חדש מעודכן · איסוף 08:00–13:00 · {formatFridayLabel(fridayDate)}</span>
          </div>
          {settings?.business_address && (
            <div className="text-[11px] font-semibold text-amber-200/90">
              📍 {settings.business_address}
            </div>
          )}
        </div>

        <div className="p-3.5 space-y-3">
          <div className="bg-white rounded-2xl border border-[#DFC3A0] overflow-hidden">
            <table className="w-full text-right text-xs border-collapse tabular-nums">
              <thead>
                <tr className="bg-[#F3E9DC] text-[#4A2816] border-b border-[#DFC3A0] font-extrabold">
                  <th className="py-2.5 px-3">מוצר</th>
                  <th className="py-2.5 px-2 text-center whitespace-nowrap">יח׳</th>
                  <th className="py-2.5 px-2 text-center whitespace-nowrap">מארז</th>
                  <th className="py-2.5 px-2 text-center whitespace-nowrap text-emerald-800">הזמנה מוקדמת</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3E9DC]">
                {classicRows.map((row) => (
                  <tr key={row.key}>
                    <td className="py-2.5 px-3 font-extrabold text-slate-900">{row.label}</td>
                    <td className="py-2.5 px-2 text-center font-bold text-slate-700 whitespace-nowrap">
                      <span dir="ltr">{row.unitPrice}</span>
                    </td>
                    <td className="py-2.5 px-2 text-center font-bold text-[#8A330B] whitespace-nowrap">
                      <span dir="ltr">{row.packPrice}</span>
                    </td>
                    <td className="py-2.5 px-2 text-center font-extrabold text-emerald-700 whitespace-nowrap">
                      <span dir="ltr">{row.preorderPrice}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="text-center text-[11px] font-extrabold text-[#6D280B] pt-1">
            מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי 23:59 (שעון ישראל)
          </div>
        </div>
      </div>

      <WhatsAppShareModal open={shareModalOpen} onClose={() => setShareModalOpen(false)} />
    </div>
  );
}
