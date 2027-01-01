export type AccentPresetId =
  | 'crimson'
  | 'cobalt'
  | 'cyan'
  | 'amber'
  | 'emerald'
  | 'plum'
  | 'custom';

export type ThemeSurfaceMode = 'cinema' | 'daylight' | 'telegram';

export interface OklchTuple {
  /** Perceptual lightness in [0, 1] */
  readonly l: number;
  /** Chroma in [0, 0.4] */
  readonly c: number;
  /** Hue angle in degrees [0, 360) */
  readonly h: number;
}

export interface AccentPresetDefinition {
  readonly id: Exclude<AccentPresetId, 'custom'>;
  readonly labelKey: string;
  readonly oklch: OklchTuple;
  readonly fallbackHex: string;
}

export interface SurfacePaletteTokens {
  readonly bgCanvas: string;
  readonly bgPanel: string;
  readonly bgElevated: string;
  readonly bgOverlay: string;
  readonly borderHairline: string;
  readonly borderStrong: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly statusOk: string;
  readonly statusWarn: string;
  readonly statusDanger: string;
  readonly statusInfo: string;
  readonly voiceRing: string;
  readonly colorScheme: 'dark' | 'light';
}

export interface ComputedThemeVariables {
  readonly '--kadr-bg-canvas': string;
  readonly '--kadr-bg-panel': string;
  readonly '--kadr-bg-elevated': string;
  readonly '--kadr-bg-overlay': string;
  readonly '--kadr-border-hairline': string;
  readonly '--kadr-border-strong': string;
  readonly '--kadr-text-primary': string;
  readonly '--kadr-text-secondary': string;
  readonly '--kadr-text-muted': string;
  readonly '--kadr-accent': string;
  readonly '--kadr-accent-hover': string;
  readonly '--kadr-accent-active': string;
  readonly '--kadr-accent-subtle': string;
  readonly '--kadr-accent-border': string;
  readonly '--kadr-accent-foreground': string;
  readonly '--kadr-status-ok': string;
  readonly '--kadr-status-warn': string;
  readonly '--kadr-status-danger': string;
  readonly '--kadr-status-info': string;
  readonly '--kadr-voice-ring': string;
}

export const SURFACE_PALETTES: Readonly<Record<'cinema' | 'daylight', SurfacePaletteTokens>> = {
  cinema: {
    bgCanvas: '#0A0A0C',
    bgPanel: '#121216',
    bgElevated: '#1B1B21',
    bgOverlay: 'rgba(10, 10, 12, 0.82)',
    borderHairline: 'rgba(255, 255, 255, 0.08)',
    borderStrong: 'rgba(255, 255, 255, 0.16)',
    textPrimary: '#F4F4F6',
    textSecondary: '#A6A6B2',
    textMuted: '#72727F',
    statusOk: 'oklch(0.72 0.16 155)',
    statusWarn: 'oklch(0.78 0.15 75)',
    statusDanger: 'oklch(0.64 0.21 25)',
    statusInfo: 'oklch(0.70 0.15 235)',
    voiceRing: 'oklch(0.74 0.17 155)',
    colorScheme: 'dark',
  },
  daylight: {
    bgCanvas: '#F5F5F7',
    bgPanel: '#FFFFFF',
    bgElevated: '#ECECF0',
    bgOverlay: 'rgba(245, 245, 247, 0.88)',
    borderHairline: 'rgba(12, 12, 16, 0.09)',
    borderStrong: 'rgba(12, 12, 16, 0.18)',
    textPrimary: '#111115',
    textSecondary: '#4E4E5A',
    textMuted: '#787886',
    statusOk: 'oklch(0.55 0.16 155)',
    statusWarn: 'oklch(0.62 0.16 70)',
    statusDanger: 'oklch(0.56 0.21 25)',
    statusInfo: 'oklch(0.56 0.17 245)',
    voiceRing: 'oklch(0.58 0.17 155)',
    colorScheme: 'light',
  },
} as const;

export interface ProviderBrandToken {
  readonly hex: string;
  readonly oklch: string;
  readonly label: string;
}

export const PROVIDER_BRAND_TOKENS = {
  youtube: {
    hex: '#FF2B2B',
    oklch: 'oklch(0.62 0.24 27)',
    label: 'YouTube',
  },
  twitch: {
    hex: '#9146FF',
    oklch: 'oklch(0.60 0.24 295)',
    label: 'Twitch',
  },
  vkvideo: {
    hex: '#0077FF',
    oklch: 'oklch(0.60 0.21 256)',
    label: 'VK Video',
  },
  rutube: {
    hex: '#00A5B5',
    oklch: 'oklch(0.66 0.12 204)',
    label: 'Rutube',
  },
  'direct-media': {
    hex: '#10B981',
    oklch: 'oklch(0.69 0.16 162)',
    label: 'Direct',
  },
  'local-file': {
    hex: '#E5A024',
    oklch: 'oklch(0.76 0.16 75)',
    label: 'Local',
  },
  vimeo: {
    hex: '#1AB7EA',
    oklch: 'oklch(0.72 0.14 218)',
    label: 'Vimeo',
  },
  okru: {
    hex: '#EE8208',
    oklch: 'oklch(0.70 0.18 58)',
    label: 'OK.ru',
  },
} as const satisfies Readonly<Record<string, ProviderBrandToken>>;

export const MOTION_TOKENS = {
  fastMs: 140,
  standardMs: 180,
  hudFadeMs: 200,
  hudIdleHideMs: 2200,
  easingStandard: 'cubic-bezier(0.2, 0, 0, 1)',
  easingEnter: 'cubic-bezier(0, 0, 0.2, 1)',
  easingExit: 'cubic-bezier(0.4, 0, 1, 1)',
} as const;

export const ACCENT_PRESET_LIST: readonly AccentPresetDefinition[] = [
  {
    id: 'crimson',
    labelKey: 'theme.accent.crimson',
    oklch: { l: 0.60, c: 0.21, h: 22 },
    fallbackHex: '#E13B48',
  },
  {
    id: 'cobalt',
    labelKey: 'theme.accent.cobalt',
    oklch: { l: 0.61, c: 0.19, h: 258 },
    fallbackHex: '#3B7BFF',
  },
  {
    id: 'cyan',
    labelKey: 'theme.accent.cyan',
    oklch: { l: 0.72, c: 0.14, h: 205 },
    fallbackHex: '#22B8CF',
  },
  {
    id: 'amber',
    labelKey: 'theme.accent.amber',
    oklch: { l: 0.76, c: 0.16, h: 72 },
    fallbackHex: '#E5A024',
  },
  {
    id: 'emerald',
    labelKey: 'theme.accent.emerald',
    oklch: { l: 0.68, c: 0.16, h: 158 },
    fallbackHex: '#1EB980',
  },
  {
    id: 'plum',
    labelKey: 'theme.accent.plum',
    oklch: { l: 0.60, c: 0.18, h: 318 },
    fallbackHex: '#B854C6',
  },
] as const;
