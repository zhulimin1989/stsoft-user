import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import zh from './locales/zh.json';
import en from './locales/en.json';

export type AppLanguage = 'zh' | 'en';

export function normalizeAppLanguage(value: unknown): AppLanguage | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace('_', '-');
  if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  return null;
}

export async function changeAppLanguage(language: AppLanguage): Promise<void> {
  localStorage.setItem('lang', language);
  document.documentElement.lang = language;
  await i18n.changeLanguage(language);
  // Keep tab title in sync with the active locale without importing auth-config
  // (avoids a circular dependency with applyPlatformMetadata).
  document.title = i18n.t('platform.documentTitle');
}

i18n.use(initReactI18next).init({
  resources: {
    zh: { translation: zh },
    en: { translation: en },
  },
  lng: normalizeAppLanguage(localStorage.getItem('lang')) ?? 'zh',
  fallbackLng: 'zh',
  interpolation: { escapeValue: false, defaultVariables: { brand: 'Raytone' } },
});

export default i18n;
