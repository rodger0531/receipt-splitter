import { create } from 'zustand';
import { en, enOne, type MessageKey } from '../locales/en.ts';
import { zhTW } from '../locales/zh-TW.ts';
import { readPref, writePref } from './localPrefs.ts';

export type Lang = 'zh-TW' | 'en';
const messages: Record<Lang, Record<MessageKey, string>> = { 'zh-TW': zhTW, en };

const initial = (): Lang => (readPref('lang') === 'en' ? 'en' : 'zh-TW');

export const useLang = create<{ lang: Lang; setLang: (l: Lang) => void }>((set) => ({
  lang: initial(),
  setLang: (lang) => {
    writePref('lang', lang);
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hant-TW';
    set({ lang });
  },
}));

export type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function translate(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  const count = key === 'assign.progress' ? vars?.total : vars?.n;
  const singular = lang === 'en' && Number(count) === 1 ? enOne[key] : undefined;
  const msg = singular ?? messages[lang][key] ?? en[key];
  return vars ? msg.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`)) : msg;
}

export function useT(): T {
  const lang = useLang((s) => s.lang);
  return (key, vars) => translate(lang, key, vars);
}
