import { usePreferencesStore } from '../../app/preferences-store';
import { useI18n } from '../../i18n';

export function LocaleSwitch() {
  const { locale, setLocale, t } = useI18n();
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  const handleSelect = (next: 'en' | 'ru') => {
    setLocale(next);
    updatePreferences({ locale: next });
  };

  return (
    <div
      role="group"
      aria-label={t('a11y.localeSwitch')}
      title={t('locale.switchTooltip')}
      className="inline-flex items-center rounded-md bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] p-0.5"
    >
      <button
        type="button"
        onClick={() => handleSelect('en')}
        aria-pressed={locale === 'en'}
        className={`h-6 px-2 rounded-[4px] text-[11px] font-medium kadr-transition-fast cursor-pointer ${
          locale === 'en'
            ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)]'
            : 'text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)]'
        }`}
      >
        {t('locale.en')}
      </button>
      <button
        type="button"
        onClick={() => handleSelect('ru')}
        aria-pressed={locale === 'ru'}
        className={`h-6 px-2 rounded-[4px] text-[11px] font-medium kadr-transition-fast cursor-pointer ${
          locale === 'ru'
            ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)]'
            : 'text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)]'
        }`}
      >
        {t('locale.ru')}
      </button>
    </div>
  );
}
