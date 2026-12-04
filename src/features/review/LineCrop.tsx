// Shows the slice of the photo a line was read from (bbox is in prepared-image coordinates).
import { useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { TARGET_WIDTH } from '../../ocr/image.ts';
import type { BBox } from '../../core/types.ts';
import { db } from '../../storage/db.ts';

export function LineCrop({ photoId, bbox }: { photoId: string; bbox: BBox }) {
  const photo = useLiveQuery(() => db.draftPhotos.get(photoId), [photoId]);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!photo || !canvas.current) return;
    let cancelled = false;
    void createImageBitmap(photo.blob).then((bmp) => {
      if (cancelled || !canvas.current) return;
      const k = photo.width / Math.round(Math.min(TARGET_WIDTH, photo.width * 4));
      const pad = (bbox.y1 - bbox.y0) * 0.6;
      const sx = Math.max(0, (bbox.x0 - pad) * k), sy = Math.max(0, (bbox.y0 - pad) * k);
      const sw = Math.min(photo.width - sx, (bbox.x1 - bbox.x0 + pad * 2) * k), sh = Math.min(photo.height - sy, (bbox.y1 - bbox.y0 + pad * 2) * k);
      const c = canvas.current;
      c.width = Math.round(Math.min(800, sw));
      c.height = Math.round((c.width * sh) / sw);
      c.getContext('2d')!.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
      bmp.close();
    });
    return () => {
      cancelled = true;
    };
  }, [photo, bbox]);
  if (!photo) return null;
  return <canvas ref={canvas} className="w-full rounded-lg ring-1 ring-slate-200" role="img" aria-label="receipt line" />;
}
