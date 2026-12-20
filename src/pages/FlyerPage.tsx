import React, { useEffect, useMemo, useState } from 'react';
import { Flame, Share2, Link2, Check, Printer, Copy } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS } from '../lib/format';
import { buildClassicMenuRows, formatClassicMenuWhatsAppText } from '../lib/classicMenuFormat';
import { useFriday } from '../context/FridayContext';
import {
  buildDigitalMenuUrl,
  buildWhatsAppShareUrl,
} from '../lib/whatsappFormat';
import {
  SALE_FORMAT_LABELS,
  isProductActiveForPricingMode,
  isProductVisibleToCustomers,
  loadStorefrontConfig,
} from '../lib/storefrontConfig';
import type { AdminProduct, BusinessSettings } from '../types';

export function FlyerPage() {
  const { fridayDate } = useFriday();
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [settings, setSettings] = useState<BusinessSettings | undefined>(undefined);
  const [storefrontCfg, setStorefrontCfg] = useState(() => loadStorefrontConfig());
  const [sharing, setSharing] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedMenuText, setCopiedMenuText] = useState(false);
  const [shareNote, setShareNote] = useState('');

  useEffect(() => {
    setStorefrontCfg(loadStorefrontConfig());
    Promise.all([
      apiFetch<{ products: AdminProduct[] }>('/api/products'),
      apiFetch<{ settings: BusinessSettings }>('/api/settings'),
    ]).then(([pRes, sRes]) => {
      setProducts(pRes.products);
      setSettings(sRes.settings);
    });
  }, []);

  const visibleProducts = useMemo(
    () =>
      products.filter(
        (p) =>
          isProductActiveForPricingMode(p, storefrontCfg.catalogPricingMode) &&
          isProductVisibleToCustomers(p.id, storefrontCfg)
      ),
    [products, storefrontCfg]
  );

  const bizName = settings?.business_name || 'דוכן שישי תימני';
  const menuUrl = buildDigitalMenuUrl();
  const classicRows = useMemo(() => buildClassicMenuRows(visibleProducts), [visibleProducts]);
  const shareText = useMemo(
    () =>
      formatClassicMenuWhatsAppText(classicRows, {
        businessName: bizName,
        address: settings?.business_address,
        pickupHours: '08:00–13:00',
        menuUrl,
      }),
    [classicRows, bizName, settings, menuUrl]
  );

  const formatFlyerPrice = (p: AdminProduct) => {
    if (p.preorder_price < p.customer_price && p.preorder_price > 0) {
      return `${formatILS(p.preorder_price)} (במקום ${formatILS(p.customer_price)})`;
    }
    return formatILS(p.customer_price);
  };

  const renderFlyerPngBlob = async (): Promise<Blob | null> => {
    const rowsCount = Math.max(1, visibleProducts.length);
    const canvas = document.createElement('canvas');
    const width = 900;
    const height = Math.max(1050, 420 + rowsCount * 68);
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FAF3E8';
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#2B1B12';
    ctx.fillRect(0, 0, width, 260);

    ctx.textAlign = 'center';
    ctx.direction = 'rtl';

    ctx.fillStyle = '#FEF3C7';
    ctx.font = 'bold 52px serif';
    ctx.fillText(bizName, width / 2, 110);

    ctx.fillStyle = '#FCD34D';
    ctx.font = 'bold 28px sans-serif';
    ctx.fillText(`מחירון יום שישי · ${formatFridayLabel(fridayDate)}`, width / 2, 175);

    ctx.fillStyle = '#FDE68A';
    ctx.font = '600 22px sans-serif';
    ctx.fillText('מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00', width / 2, 222);

    let y = 315;
    for (const p of visibleProducts) {
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.roundRect(60, y - 28, width - 120, 56, 14);
      ctx.fill();

      const fmt = p.sale_format || 'unit';
      const units = p.units_per_pack || 1;
      const fmtSuffix =
        fmt !== 'unit' || units > 1 ? ` (${SALE_FORMAT_LABELS[fmt]} ×${units})` : '';

      ctx.fillStyle = '#1E242B';
      ctx.font = 'bold 25px sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(`${p.name}${fmtSuffix}`, width - 90, y + 8);

      ctx.fillStyle = '#C85A17';
      ctx.font = 'bold 26px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(formatFlyerPrice(p), 90, y + 8);

      y += 66;
    }

    ctx.textAlign = 'center';
    ctx.fillStyle = '#4A2816';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText('להזמנה מהירה אונליין — לחצו על הקישור בהודעה', width / 2, height - 45);

    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
  };

  const handleShareFlyerDirect = async () => {
    setSharing(true);
    setShareNote('');
    try {
      const blob = await renderFlyerPngBlob();
      if (blob && navigator.share) {
        const file = new File([blob], 'friday-menu-flyer.png', { type: 'image/png' });
        const navAny = navigator as Navigator & {
          canShare?: (data: ShareData) => boolean;
        };
        if (navAny.canShare && navAny.canShare({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: bizName,
            text: shareText,
          });
          setShareNote('הפלייר שותף בהצלחה ✓');
          return;
        }
        await navigator.share({
          title: bizName,
          text: shareText,
          url: menuUrl,
        });
        setShareNote('הקישור שותף בהצלחה ✓');
        return;
      }
      window.open(buildWhatsAppShareUrl(shareText), '_blank', 'noopener,noreferrer');
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        window.open(buildWhatsAppShareUrl(shareText), '_blank', 'noopener,noreferrer');
      }
    } finally {
      setSharing(false);
    }
  };

  const handleCopyLink = async () => {
    await navigator.clipboard.writeText(menuUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  return (
    <div className="max-w-md mx-auto space-y-4">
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

        <div className="p-4 space-y-3 text-sm">
          {/* תצוגת מחירון קלאסי עם נקודות והפרדת "/" */}
          <div className="bg-white rounded-2xl border border-[#DFC3A0] p-4 space-y-2 text-xs">
            {classicRows.map((row) => (
              <div key={row.key} className="flex items-baseline gap-1.5">
                <span className="font-extrabold text-slate-900 shrink-0">{row.label}</span>
                <span className="flex-1 border-b border-dotted border-[#B89872] mx-1" />
                <span className="font-extrabold text-sm text-[#C85A17] tabular-nums shrink-0">
                  {row.priceText}
                  {row.preorderNote && (
                    <span className="text-[10px] text-emerald-700 mr-1">({row.preorderNote})</span>
                  )}
                </span>
              </div>
            ))}
          </div>

          <div className="text-center text-[11px] font-extrabold text-[#6D280B] pt-1">
            מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00
          </div>
        </div>
      </div>

      <div className="space-y-2 print:hidden">
        <button
          type="button"
          disabled={sharing}
          onClick={handleShareFlyerDirect}
          className="w-full min-h-[48px] py-3 px-4 rounded-2xl bg-[#25D366] hover:bg-[#1EB958] text-white font-extrabold text-sm flex items-center justify-center gap-2 active:scale-[0.99]"
        >
          <Share2 className="w-4 h-4" />
          <span>{sharing ? 'מכין פלייר לשיתוף...' : 'שתף מחירון מעוצב לוואטסאפ'}</span>
        </button>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="py-2.5 px-3 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white font-extrabold text-xs flex items-center justify-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>הדפסת מחירון</span>
          </button>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(shareText).catch(() => {});
              setCopiedMenuText(true);
              setTimeout(() => setCopiedMenuText(false), 1800);
            }}
            className="py-2.5 px-3 rounded-xl bg-white border border-[#E8D5BE] text-slate-800 font-extrabold text-xs flex items-center justify-center gap-1.5"
          >
            {copiedMenuText ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedMenuText ? 'הטקסט הועתק!' : 'העתק טקסט לוואטסאפ'}</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleCopyLink}
          className="w-full py-2.5 px-4 rounded-xl bg-white border border-[#E8D5BE] text-[#8A330B] font-extrabold text-xs flex items-center justify-center gap-1.5"
        >
          {copiedLink ? <Check className="w-4 h-4 text-emerald-600" /> : <Link2 className="w-4 h-4" />}
          <span>{copiedLink ? 'קישור התפריט הועתק!' : 'העתק קישור לתפריט הלקוחות'}</span>
        </button>

        {shareNote && (
          <div className="text-center text-xs font-bold text-emerald-700">{shareNote}</div>
        )}
      </div>
    </div>
  );
}
