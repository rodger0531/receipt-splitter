import { useEffect, useRef } from 'react';

/**
 * Handlers for a long press (a finger held still, or a right-click) on an element that also has a tap action: after a
 * long press, the click that follows the release is swallowed, so the tap action does not run too. Moving the finger
 * (scrolling) cancels it.
 */
export function useLongPress(onLongPress: () => void, ms = 550) {
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const cancel = () => {
    window.clearTimeout(timer.current);
    start.current = null;
  };
  const fire = () => {
    cancel();
    fired.current = true;
    navigator.vibrate?.(10);
    onLongPress();
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      // A new press: a long press before it is over (its release may have landed on the menu it opened, so no click
      // came to clear it), and a right-click opens the menu through contextmenu.
      fired.current = false;
      if (e.button !== 0) return; // a finger, a pen, or the main mouse button
      start.current = { x: e.clientX, y: e.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(fire, ms);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    // A right-click, or the long press of browsers that report one (Android): the menu instead of the browser's.
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      if (!fired.current) fire();
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (!fired.current || e.detail === 0) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}
