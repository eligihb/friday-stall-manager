import React, { useRef, useState } from 'react';
import { Camera, Trash2, X } from 'lucide-react';
import type { PaymentMethod } from '../types';

export function isDigitalPaymentMethod(method: PaymentMethod | string): boolean {
  return method === 'bit' || method === 'paybox' || method === 'transfer' || method === 'credit_card';
}

async function compressImageToDataUrl(file: File, maxWidth = 640, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('שגיאה בקריאת הקובץ'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('קובץ תמונה לא תקין'));
      img.onload = () => {
        const scale = Math.min(1, maxWidth / Math.max(1, img.width));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

interface PaymentProofUploadProps {
  proofImage: string | null;
  onChangeProofImage: (next: string | null) => void;
  reference?: string;
  onChangeReference?: (next: string) => void;
  compact?: boolean;
}

export function PaymentProofUpload({
  proofImage,
  onChangeProofImage,
  reference,
  onChangeReference,
  compact = false,
}: PaymentProofUploadProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    try {
      const compressed = await compressImageToDataUrl(file);
      onChangeProofImage(compressed);
    } catch {
      // ignore invalid file
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <div className={`rounded-xl border border-sky-200 bg-sky-50/50 ${compact ? 'p-2' : 'p-2.5'} space-y-2`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11px] font-extrabold text-sky-900 inline-flex items-center gap-1">
          <span>🧾</span>
          <span>צילום מסך אסמכתא (דחוס)</span>
        </span>
        <div className="flex items-center gap-1.5">
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={(e) => void handleFile(e)}
            className="hidden"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            className="px-2.5 py-1 rounded-lg bg-white hover:bg-sky-100 border border-sky-300 text-sky-900 text-[11px] font-extrabold inline-flex items-center gap-1"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>{busy ? 'דוחס...' : proofImage ? 'החלף צילום' : 'העלה צילום'}</span>
          </button>
          {proofImage && (
            <>
              <button
                type="button"
                onClick={() => setPreviewOpen(true)}
                className="px-2 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-extrabold"
              >
                צפה
              </button>
              <button
                type="button"
                onClick={() => onChangeProofImage(null)}
                className="p-1 rounded-lg text-red-600 hover:bg-red-50"
                title="הסר צילום"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {onChangeReference && (
        <input
          type="text"
          value={reference || ''}
          onChange={(e) => onChangeReference(e.target.value)}
          placeholder="מספר אסמכתא (אופציונלי)"
          className="w-full px-2.5 py-1.5 rounded-lg border border-sky-200 bg-white text-xs font-semibold"
        />
      )}

      {proofImage && (
        <div className="flex items-center gap-2">
          <img
            src={proofImage}
            alt="אסמכתא"
            onClick={() => setPreviewOpen(true)}
            className="w-12 h-12 rounded-lg object-cover border border-sky-300 cursor-pointer"
          />
          <span className="text-[11px] font-bold text-emerald-700">✓ צילום אסמכתא צורף ומוכן לשמירה</span>
        </div>
      )}

      {previewOpen && proofImage && (
        <div
          className="fixed inset-0 z-[100] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setPreviewOpen(false)}
        >
          <div
            className="relative max-w-lg w-full bg-white rounded-2xl p-3 space-y-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-slate-900">🧾 צילום מסך אסמכתא</span>
              <button
                type="button"
                onClick={() => setPreviewOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img src={proofImage} alt="אסמכתא" className="w-full max-h-[75vh] object-contain rounded-xl" />
          </div>
        </div>
      )}
    </div>
  );
}

export function PaymentProofViewerButton({
  proofImage,
  reference,
  title = 'צפה בצילום אסמכתא',
}: {
  proofImage?: string | null;
  reference?: string | null;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  if (!proofImage) return null;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title={title}
        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-800 text-[11px] font-extrabold transition-colors"
      >
        <span>🧾</span>
        <span className="hidden sm:inline">אסמכתא</span>
      </button>
      {open && (
        <div
          className="fixed inset-0 z-[100] bg-black/75 flex items-center justify-center p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="relative max-w-lg w-full bg-white rounded-2xl p-3 space-y-2 text-right"
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-slate-900">
                🧾 צילום מסך אסמכתא{reference ? ` · #${reference}` : ''}
              </span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img src={proofImage} alt="אסמכתא" className="w-full max-h-[75vh] object-contain rounded-xl" />
          </div>
        </div>
      )}
    </>
  );
}
