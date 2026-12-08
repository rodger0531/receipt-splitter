import { useEffect, useRef, type ReactNode } from 'react';

/**
 * Every image type, plus HEIC/HEIF by name: some systems (Windows) give .heic files no image type, which would hide
 * them from an image/* picker. Decoding: see normalisePhoto.
 */
const PHOTO_TYPES = 'image/*,image/heic,image/heif,.heic,.heif,.jpg,.jpeg,.png,.webp';

/**
 * Photo picker: a <label> around a hidden input, so the tap itself opens the camera/gallery. `onPicking` says when the
 * camera/gallery opens (true) and when it closes with photos or without (false), for pages that should wait meanwhile.
 */
export function PhotoPicker({ children, className, camera, onFiles, onPicking, disabled }: { children: ReactNode; className: string; camera?: boolean; onFiles: (f: File[]) => void; onPicking?: (open: boolean) => void; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  // Closed without a photo: React has no prop for the input's cancel event.
  useEffect(() => {
    const el = input.current;
    if (!el || !onPicking) return;
    const cancel = () => onPicking(false);
    el.addEventListener('cancel', cancel);
    return () => el.removeEventListener('cancel', cancel);
  }, [onPicking]);
  return (
    <label className={`inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-control font-medium ${disabled ? 'pointer-events-none opacity-50' : ''} ${className}`}>
      {children}
      <input
        ref={input}
        type="file"
        accept={camera ? 'image/*' : PHOTO_TYPES}
        {...(camera ? { capture: 'environment' as const } : { multiple: true })}
        className="sr-only"
        disabled={disabled}
        onClick={() => onPicking?.(true)}
        onChange={(e) => {
          // Copy first: the FileList is live and empties when the input is reset.
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          onPicking?.(false);
          if (files.length) onFiles(files);
        }}
      />
    </label>
  );
}
