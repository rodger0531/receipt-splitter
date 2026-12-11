import type { ReactNode } from 'react';

/**
 * Every image type, plus HEIC/HEIF by name: some systems (Windows) give .heic files no image type, which would hide
 * them from an image/* picker. Decoding: see normalisePhoto.
 */
const PHOTO_TYPES = 'image/*,image/heic,image/heif,.heic,.heif,.jpg,.jpeg,.png,.webp';

/** Photo picker: a <label> around a hidden input, so the tap itself opens the camera/gallery. */
export function PhotoPicker({ children, className, camera, single, onFiles, disabled }: { children: ReactNode; className: string; camera?: boolean; single?: boolean; onFiles: (f: File[]) => void; disabled?: boolean }) {
  return (
    <label className={`focus-within:outline-2 focus-within:outline-focus inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-control font-medium ${disabled ? 'pointer-events-none opacity-50' : ''} ${className}`}>
      {children}
      <input
        type="file"
        accept={camera ? 'image/*' : PHOTO_TYPES}
        {...(camera ? { capture: 'environment' as const } : { multiple: !single })}
        className="sr-only"
        disabled={disabled}
        onChange={(e) => {
          // Copy first: the FileList is live and empties when the input is reset.
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </label>
  );
}
