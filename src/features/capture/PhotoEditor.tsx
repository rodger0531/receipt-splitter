import { useEffect, useMemo, useState } from 'react';
import { useT } from '../../app/i18n.ts';
import { PhotoPicker } from '../../components/PhotoPicker.tsx';
import { Button, Sheet, toast } from '../../components/ui.tsx';
import { editPhoto, type CropEdges } from '../../ocr-browser/photos.ts';
import type { DraftPhoto } from '../../storage/db.ts';

const emptyCrop: CropEdges = { top: 0, right: 0, bottom: 0, left: 0 };
const opposite = { top: 'bottom', right: 'left', bottom: 'top', left: 'right' } as const;

export function PhotoEditor({ photo, onClose, onReplace, onRetake }: {
  photo: DraftPhoto;
  onClose: () => void;
  onReplace: (photo: DraftPhoto, image: Pick<DraftPhoto, 'blob' | 'width' | 'height'>) => Promise<boolean>;
  onRetake: (photo: DraftPhoto, file: File) => Promise<boolean>;
}) {
  const t = useT();
  const [turns, setTurns] = useState(0);
  const [crop, setCrop] = useState(emptyCrop);
  const [cropping, setCropping] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = useMemo(() => URL.createObjectURL(photo.blob), [photo.blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  const ratio = turns % 2 ? photo.height / photo.width : photo.width / photo.height;
  const change = async (action: () => Promise<boolean>) => {
    setBusy(true);
    try {
      if (await action()) onClose();
      else setBusy(false);
    } catch {
      setBusy(false);
      toast(t('capture.photoEditFailed'));
    }
  };
  return (
    <Sheet open onClose={onClose} title={t('capture.photoEditor')}>
      <div className="grid gap-3">
        <div className="relative mx-auto overflow-hidden rounded-control bg-inset" style={{ aspectRatio: ratio, width: `min(100%, ${Math.min(420, 280 * ratio)}px)` }}>
          <img src={url} alt={t('capture.photoPreview')} className="absolute top-1/2 left-1/2 max-w-none -translate-x-1/2 -translate-y-1/2"
            style={{ width: `${turns % 2 ? 100 / ratio : 100}%`, transform: `rotate(${turns * 90}deg)` }} />
          {cropping && <div aria-hidden className="absolute border-2 border-white shadow-[0_0_0_500px_#0009]"
            style={{ top: `${crop.top}%`, right: `${crop.right}%`, bottom: `${crop.bottom}%`, left: `${crop.left}%` }} />}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={busy} onClick={() => { setTurns((value) => (value + 1) % 4); setCrop(({ top, right, bottom, left }) => ({ top: left, right: top, bottom: right, left: bottom })); }}>{t('capture.rotatePhoto')}</Button>
          <Button disabled={busy} aria-expanded={cropping} onClick={() => setCropping(!cropping)}>{t('capture.cropPhoto')}</Button>
          <PhotoPicker camera disabled={busy} className="bg-card ring-1 ring-line-strong" onFiles={([file]) => { if (file) void change(() => onRetake(photo, file)); }}>
            {t('capture.retakePhoto')}
          </PhotoPicker>
          <PhotoPicker single disabled={busy} className="bg-card ring-1 ring-line-strong" onFiles={([file]) => { if (file) void change(() => onRetake(photo, file)); }}>
            {t('capture.replacePhoto')}
          </PhotoPicker>
        </div>
        {cropping && (
          <div className="grid grid-cols-2 gap-2">
            {(Object.keys(crop) as (keyof CropEdges)[]).map((edge) => (
              <label key={edge} className="grid min-w-0 gap-1 text-sm">
                {t(`capture.crop.${edge}`)} {crop[edge]}%
                <input className="min-h-10 w-full" type="range" min={0} max={90 - crop[opposite[edge]]} value={crop[edge]} disabled={busy}
                  onChange={(e) => setCrop({ ...crop, [edge]: Number(e.target.value) })} />
              </label>
            ))}
          </div>
        )}
        <Button variant="primary" disabled={busy || (!turns && Object.values(crop).every((value) => value === 0))} onClick={() => void change(async () => {
          const saved = await onReplace(photo, await editPhoto(photo.blob, turns, crop));
          if (!saved) toast(t('capture.photoEditFailed'));
          return saved;
        })}>
          {t('capture.applyPhoto')}
        </Button>
      </div>
    </Sheet>
  );
}
