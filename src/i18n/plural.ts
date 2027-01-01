import type { AppLocale, PluralForms } from './types';

const pluralRulesCache = new Map<AppLocale, Intl.PluralRules>();

function getPluralRules(locale: AppLocale): Intl.PluralRules {
  let rules = pluralRulesCache.get(locale);
  if (!rules) {
    rules = new Intl.PluralRules(locale);
    pluralRulesCache.set(locale, rules);
  }
  return rules;
}

/**
 * Selects the grammatically correct plural noun form for a given count and locale
 * using native `Intl.PluralRules` (including full Russian `one` / `few` / `many` / `other` morphology).
 */
export function selectPluralForm(
  locale: AppLocale,
  count: number,
  forms: PluralForms
): string {
  if (count === 0 && forms.zero !== undefined) {
    return forms.zero;
  }

  const category = getPluralRules(locale).select(Math.abs(count));

  switch (category) {
    case 'one':
      return forms.one;
    case 'few':
      return forms.few ?? forms.other;
    case 'many':
      return forms.many ?? forms.other;
    case 'zero':
      return forms.zero ?? forms.many ?? forms.other;
    default:
      return forms.other;
  }
}

/**
 * Formats a numeric count with its localized plural noun form.
 * Example (ru): `formatCount('ru', 1, viewerForms)` -> `"1 зритель"`
 * Example (ru): `formatCount('ru', 2, viewerForms)` -> `"2 зрителя"`
 * Example (ru): `formatCount('ru', 5, viewerForms)` -> `"5 зрителей"`
 */
export function formatCount(
  locale: AppLocale,
  count: number,
  forms: PluralForms
): string {
  const form = selectPluralForm(locale, count, forms);
  return `${count} ${form}`;
}

export const pluralize = formatCount;
