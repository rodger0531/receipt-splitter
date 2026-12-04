import { create } from 'zustand';
import { en, type MessageKey } from '../locales/en.ts';
import { zhTW } from '../locales/zh-TW.ts';

export type Lang = 'zh-TW' | 'en';
const messages: Record<Lang, Record<MessageKey, string>> = { 'zh-TW': zhTW, en };

const initial = (): Lang => (typeof localStorage !== 'undefined' && localStorage.getItem('lang') === 'en' ? 'en' : 'zh-TW');

export const useLang = create<{ lang: Lang; setLang: (l: Lang) => void }>((set) => ({
  lang: initial(),
  setLang: (lang) => {
    localStorage.setItem('lang', lang);
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hant-TW';
    set({ lang });
  },
}));

export type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

export function translate(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  const msg = messages[lang][key] ?? en[key];
  return vars ? msg.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`)) : msg;
}

export function useT(): T {
  const lang = useLang((s) => s.lang);
  return (key, vars) => translate(lang, key, vars);
}
