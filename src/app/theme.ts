// Light or dark: follows the phone unless chosen in Settings. Kept in localStorage (like the language),
// so index.html can apply it before the first paint; this module keeps it in step afterwards.
import { create } from 'zustand';

export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'theme';
// The browser bar takes the page colour in dark mode, and the brand teal in light mode.
const BAR = { light: '#0f766e', dark: '#020617' } as const;

const media = () => (typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null);

export function readThemePref(): ThemePref {
  const v = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
  return v === 'light' || v === 'dark' ? v : 'system';
}

/** The mode a preference gives on this device right now. */
export const resolveMode = (pref: ThemePref, systemDark: boolean): 'light' | 'dark' => (pref === 'system' ? (systemDark ? 'dark' : 'light') : pref);

function apply(pref: ThemePref) {
  const mode = resolveMode(pref, media()?.matches ?? false);
  const root = document.documentElement;
  root.dataset.mode = mode;
  root.style.colorScheme = mode;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR[mode]);
}

export const useTheme = create<{ pref: ThemePref; setPref: (p: ThemePref) => void }>((set) => ({
  pref: readThemePref(),
  setPref: (pref) => {
    if (pref === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
    apply(pref);
    set({ pref });
  },
}));

/** Apply the saved choice, and follow the phone's setting while the choice is "system". */
export function initTheme() {
  apply(readThemePref());
  media()?.addEventListener('change', () => apply(useTheme.getState().pref));
}
