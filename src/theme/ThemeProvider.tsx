import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { usePreferencesStore } from '../app/preferences-store';
import type { PlatformBridge, TelegramThemeSnapshot } from '../platform/types';
import {
  computeThemeBundle,
  normalizeHex,
  type ResolvedThemeBundle,
} from './oklch';
import type { AccentPresetId, ThemeSurfaceMode } from './tokens';

export interface ThemeContextValue {
  readonly bundle: ResolvedThemeBundle;
  readonly themeMode: ThemeSurfaceMode;
  readonly accentPreset: AccentPresetId;
  readonly customAccentHex: string;
  readonly ambientCanvasEnabled: boolean;
  readonly telegramThemeAvailable: boolean;
  readonly setThemeMode: (mode: ThemeSurfaceMode) => void;
  readonly setAccentPreset: (preset: AccentPresetId) => void;
  readonly setCustomAccentHex: (hex: string) => void;
  readonly setAmbientCanvasEnabled: (enabled: boolean) => void;
}

const defaultBundle = computeThemeBundle('cinema', 'crimson', '#E13B48', null);

const ThemeContext = createContext<ThemeContextValue>({
  bundle: defaultBundle,
  themeMode: 'cinema',
  accentPreset: 'crimson',
  customAccentHex: '#E13B48',
  ambientCanvasEnabled: true,
  telegramThemeAvailable: false,
  setThemeMode: () => {},
  setAccentPreset: () => {},
  setCustomAccentHex: () => {},
  setAmbientCanvasEnabled: () => {},
});

export interface ThemeProviderProps {
  readonly children: ReactNode;
  readonly bridge?: PlatformBridge | null;
}

export function ThemeProvider({ children, bridge }: ThemeProviderProps) {
  const themeMode = usePreferencesStore((s) => s.themeMode);
  const accentPreset = usePreferencesStore((s) => s.accentPreset);
  const customAccentHex = usePreferencesStore((s) => s.customAccentHex);
  const ambientCanvasEnabled = usePreferencesStore((s) => s.ambientCanvasEnabled);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  const [telegramTheme, setTelegramTheme] = useState<TelegramThemeSnapshot | null>(
    () => bridge?.getTelegramTheme() ?? null
  );

  useEffect(() => {
    if (!bridge) {
      setTelegramTheme(null);
      return;
    }
    setTelegramTheme(bridge.getTelegramTheme());
    return bridge.onTelegramThemeChange((next) => {
      setTelegramTheme(next);
    });
  }, [bridge]);

  const bundle = useMemo(
    () => computeThemeBundle(themeMode, accentPreset, customAccentHex, telegramTheme),
    [themeMode, accentPreset, customAccentHex, telegramTheme]
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.dataset.theme = bundle.mode;
    root.dataset.colorScheme = bundle.colorScheme;
    root.style.colorScheme = bundle.colorScheme;

    const entries = Object.entries(bundle.variables) as Array<[string, string]>;
    for (const [varName, value] of entries) {
      root.style.setProperty(varName, value);
    }

    const metaThemeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (metaThemeColor) {
      metaThemeColor.content = bundle.headerHex;
    }

    bridge?.setChromeColors(bundle.headerHex, bundle.backgroundHex);
  }, [bundle, bridge]);

  const setThemeMode = useCallback(
    (mode: ThemeSurfaceMode) => {
      updatePreferences({ themeMode: mode });
    },
    [updatePreferences]
  );

  const setAccentPreset = useCallback(
    (preset: AccentPresetId) => {
      updatePreferences({ accentPreset: preset });
    },
    [updatePreferences]
  );

  const setCustomAccentHex = useCallback(
    (hex: string) => {
      const normalized = normalizeHex(hex);
      if (normalized) {
        updatePreferences({ accentPreset: 'custom', customAccentHex: normalized });
      }
    },
    [updatePreferences]
  );

  const setAmbientCanvasEnabled = useCallback(
    (enabled: boolean) => {
      updatePreferences({ ambientCanvasEnabled: enabled });
    },
    [updatePreferences]
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      bundle,
      themeMode,
      accentPreset,
      customAccentHex,
      ambientCanvasEnabled,
      telegramThemeAvailable: telegramTheme !== null || bridge?.kind === 'telegram',
      setThemeMode,
      setAccentPreset,
      setCustomAccentHex,
      setAmbientCanvasEnabled,
    }),
    [
      bundle,
      themeMode,
      accentPreset,
      customAccentHex,
      ambientCanvasEnabled,
      telegramTheme,
      bridge?.kind,
      setThemeMode,
      setAccentPreset,
      setCustomAccentHex,
      setAmbientCanvasEnabled,
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
