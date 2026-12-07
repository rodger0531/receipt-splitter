import type { ReactNode } from 'react';

/** Photo picker: a <label> around a hidden input, so the tap itself opens the camera/gallery. */
export function PhotoPicker({ children, className, camera, onFiles, disabled }: { children: ReactNode; className: string; camera?: boolean; onFiles: (f: File[]) => void; disabled?: boolean }) {
  return (
    <label className={`inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-control font-medium ${disabled ? 'pointer-events-none opacity-50' : ''} ${className}`}>
      {children}
      <input
        type="file"
        accept="image/*"
        {...(camera ? { capture: 'environment' as const } : { multiple: true })}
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

