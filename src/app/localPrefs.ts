// Small device preferences (language, theme) in localStorage. Storage can be missing or throw
// (blocked site data, some private modes): then the app still starts, with the defaults, and simply forgets the choice.

export function readPref(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

/** Save a preference; null removes it. */
export function writePref(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not saved: the choice lasts until the page is closed.
  }
}
