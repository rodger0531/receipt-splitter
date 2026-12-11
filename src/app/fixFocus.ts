import { useEffect } from 'react';

export function useFixFocus(target: string | undefined, ready: boolean) {
  useEffect(() => {
    if (!target || !ready) return;
    const frame = requestAnimationFrame(() => {
      const anchor = document.getElementById(`fix-${target}`);
      const control = anchor?.querySelector<HTMLElement>('[data-fix-control]:not(:disabled)')
        ?? anchor?.querySelector<HTMLElement>('[role=radiogroup] button:not(:disabled)')
        ?? anchor?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? anchor;
      control?.scrollIntoView({ block: 'center' });
      control?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [target, ready]);
}
