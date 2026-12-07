// Light or dark: follows the phone unless chosen in Settings. Kept in localStorage (like the language),
// so index.html can apply it before the first paint; this module keeps it in step afterwards.
import { create } from 'zustand';
import { readPref, writePref } from './localPrefs.ts';

export type ThemePref = 'system' | 'light' | 'dark';

const KEY = 'theme';
// The browser bar takes the page colour in dark mode, and the brand teal in light mode.
const BAR = { light: '#0f766e', dark: '#020617' } as const;

const media = () => (typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null);

export function readThemePref(): ThemePref {
  const v = readPref(KEY);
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
    writePref(KEY, pref === 'system' ? null : pref);
    apply(pref);
    set({ pref });
  },
}));

let started = false;

/**
 * Apply the saved choice, follow the phone's setting while the choice is "system", and take a choice made
 * in another tab of the app. Runs once; a second call (hot reload) adds no more listeners.
 */
export function initTheme() {
  apply(readThemePref());
  if (started) return;
  started = true;
  media()?.addEventListener('change', () => apply(useTheme.getState().pref));
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key !== KEY && e.key !== null) return; // null: the other tab cleared all storage
      const pref = readThemePref();
      apply(pref);
      useTheme.setState({ pref });
    });
  }
}
