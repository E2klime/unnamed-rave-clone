import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { DEFAULT_LOCALE, type AppLocale, type LocalePreference } from '../config';
import { en } from './en';
import { formatCount as formatCountWithForms, selectPluralForm } from './plural';
import { ru } from './ru';
import type {
  Dictionary,
  InterpolationParams,
  PluralForms,
  PluralNounKey,
  TranslationKey,
} from './types';

export type {
  AppLocale,
  Dictionary,
  InterpolationParams,
  LeafStringKeys,
  LocalePreference,
  PluralForms,
  PluralNounKey,
  TranslationKey,
} from './types';
export { en } from './en';
export { ru } from './ru';
export {
  formatCount as formatCountWithForms,
  pluralize as pluralizeWithForms,
  selectPluralForm,
} from './plural';

const STORAGE_KEY = 'kadr.locale';

export const DICTIONARIES: Readonly<Record<AppLocale, Dictionary>> = {
  en,
  ru,
};

interface TelegramGlobalWindow {
  Telegram?: {
    WebApp?: {
      initDataUnsafe?: {
        user?: {
          language_code?: string;
        };
      };
    };
  };
}

function normalizeLanguageTag(tag: string | undefined | null): AppLocale | null {
  if (!tag) return null;
  const lower = tag.trim().toLowerCase();
  if (lower.startsWith('ru')) return 'ru';
  if (lower.startsWith('en')) return 'en';
  return null;
}

/**
 * Auto-detects the preferred locale from Telegram WebApp user language_code
 * first, falling back to browser navigator.languages / navigator.language.
 */
export function detectSystemLocale(): AppLocale {
  if (typeof window !== 'undefined') {
    const tgLang = (window as unknown as TelegramGlobalWindow).Telegram?.WebApp
      ?.initDataUnsafe?.user?.language_code;
    const fromTg = normalizeLanguageTag(tgLang);
    if (fromTg) return fromTg;
  }

  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) {
      for (const lang of navigator.languages) {
        const matched = normalizeLanguageTag(lang);
        if (matched) return matched;
      }
    }
    const fromSingle = normalizeLanguageTag(navigator.language);
    if (fromSingle) return fromSingle;
  }

  return 'en';
}

export function resolveLocale(preference: LocalePreference): AppLocale {
  if (preference === 'en' || preference === 'ru') {
    return preference;
  }
  return detectSystemLocale();
}

export function getDictionary(locale: AppLocale): Dictionary {
  return DICTIONARIES[locale] ?? en;
}

function readStoredPreference(): LocalePreference | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'en' || raw === 'ru' || raw === 'auto') {
      return raw;
    }
  } catch {
    // Storage may be restricted in sandboxed WebViews.
  }
  return null;
}

function writeStoredPreference(pref: LocalePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function interpolate(
  template: string,
  params?: InterpolationParams
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const value = params[key];
    return value !== undefined ? String(value) : match;
  });
}

/**
 * Resolves a dot-separated translation key against a dictionary and applies `{param}` interpolation.
 */
export function translate(
  dict: Dictionary,
  key: TranslationKey | string,
  params?: InterpolationParams
): string {
  const segments = key.split('.');
  let current: unknown = dict;
  for (const segment of segments) {
    if (current && typeof current === 'object' && segment in current) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return key;
    }
  }
  if (typeof current !== 'string') {
    return key;
  }
  return interpolate(current, params);
}

export function formatNounCount(
  locale: AppLocale,
  count: number,
  noun: PluralNounKey
): string {
  const forms: PluralForms = getDictionary(locale).plurals[noun];
  return formatCountWithForms(locale, count, forms);
}

export interface I18nContextValue {
  readonly locale: AppLocale;
  readonly preference: LocalePreference;
  readonly dict: Dictionary;
  readonly setLocale: (next: LocalePreference) => void;
  readonly toggleLocale: () => void;
  readonly t: (key: TranslationKey | string, params?: InterpolationParams) => string;
  readonly formatCount: (count: number, noun: PluralNounKey) => string;
  readonly pluralize: (count: number, noun: PluralNounKey) => string;
}

function createDefaultContextValue(): I18nContextValue {
  const locale = resolveLocale(DEFAULT_LOCALE);
  const dict = getDictionary(locale);
  const formatCountFn = (count: number, noun: PluralNounKey) =>
    formatNounCount(locale, count, noun);

  return {
    locale,
    preference: DEFAULT_LOCALE,
    dict,
    setLocale: () => {},
    toggleLocale: () => {},
    t: (key, params) => translate(dict, key, params),
    formatCount: formatCountFn,
    pluralize: formatCountFn,
  };
}

const I18nContext = createContext<I18nContextValue>(createDefaultContextValue());

export interface I18nProviderProps {
  readonly children: ReactNode;
  readonly initialPreference?: LocalePreference;
  readonly preference?: LocalePreference;
  readonly onPreferenceChange?: (next: LocalePreference) => void;
}

export function I18nProvider({
  children,
  initialPreference,
  preference: controlledPreference,
  onPreferenceChange,
}: I18nProviderProps) {
  const [internalPref, setInternalPref] = useState<LocalePreference>(
    () => controlledPreference ?? initialPreference ?? readStoredPreference() ?? DEFAULT_LOCALE
  );

  const preference = controlledPreference ?? internalPref;
  const locale = useMemo(() => resolveLocale(preference), [preference]);
  const dict = useMemo(() => getDictionary(locale), [locale]);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const setLocale = useCallback(
    (next: LocalePreference) => {
      if (controlledPreference === undefined) {
        setInternalPref(next);
      }
      writeStoredPreference(next);
      onPreferenceChange?.(next);
    },
    [controlledPreference, onPreferenceChange]
  );

  const toggleLocale = useCallback(() => {
    setLocale(locale === 'en' ? 'ru' : 'en');
  }, [locale, setLocale]);

  const t = useCallback(
    (key: TranslationKey | string, params?: InterpolationParams) =>
      translate(dict, key, params),
    [dict]
  );

  const formatCount = useCallback(
    (count: number, noun: PluralNounKey) => formatNounCount(locale, count, noun),
    [locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      preference,
      dict,
      setLocale,
      toggleLocale,
      t,
      formatCount,
      pluralize: formatCount,
    }),
    [locale, preference, dict, setLocale, toggleLocale, t, formatCount]
  );

  return createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
