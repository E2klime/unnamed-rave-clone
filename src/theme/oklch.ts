import type { TelegramThemeSnapshot } from '../platform/types';
import {
  ACCENT_PRESET_LIST,
  SURFACE_PALETTES,
  type AccentPresetId,
  type ComputedThemeVariables,
  type OklchTuple,
  type SurfacePaletteTokens,
  type ThemeSurfaceMode,
} from './tokens';

export interface RgbTuple {
  /** Red channel in [0, 255] */
  readonly r: number;
  /** Green channel in [0, 255] */
  readonly g: number;
  /** Blue channel in [0, 255] */
  readonly b: number;
}

export interface LinearRgbTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface OklabTuple {
  readonly l: number;
  readonly a: number;
  readonly b: number;
}

export interface ComputedAccentScale {
  readonly baseOklch: OklchTuple;
  readonly accent: string;
  readonly accentHover: string;
  readonly accentActive: string;
  readonly accentSubtle: string;
  readonly accentBorder: string;
  readonly accentForeground: string;
  readonly accentHex: string;
  readonly foregroundContrast: number;
}

export interface ResolvedThemeBundle {
  readonly mode: ThemeSurfaceMode;
  readonly colorScheme: 'dark' | 'light';
  readonly accentPreset: AccentPresetId;
  readonly accentOklch: OklchTuple;
  readonly accentHex: string;
  readonly foregroundContrast: number;
  readonly headerHex: string;
  readonly backgroundHex: string;
  readonly variables: ComputedThemeVariables;
}

const DARK_INK_HEX = '#060608';
const LIGHT_INK_HEX = '#FFFFFF';
const GAMUT_EPSILON = 1e-4;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function normalizeHue(hue: number): number {
  if (!Number.isFinite(hue)) return 0;
  const mod = hue % 360;
  return mod < 0 ? mod + 360 : mod;
}

export function normalizeHex(input: string): string | null {
  const cleaned = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned
      .split('')
      .map((ch) => ch + ch)
      .join('');
    return `#${expanded.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  return null;
}

export function isValidHex(input: string): boolean {
  return normalizeHex(input) !== null;
}

export function hexToRgb(hex: string): RgbTuple | null {
  const normalized = normalizeHex(hex);
  if (!normalized) return null;
  const r = parseInt(normalized.slice(1, 3), 16);
  const g = parseInt(normalized.slice(3, 5), 16);
  const b = parseInt(normalized.slice(5, 7), 16);
  return { r, g, b };
}

export function rgbToHex(rgb: RgbTuple): string {
  const toByte = (v: number) =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toByte(rgb.r)}${toByte(rgb.g)}${toByte(rgb.b)}`;
}

export function srgbChannelToLinear(channel01: number): number {
  const c = clamp(channel01, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearChannelToSrgb(linear: number): number {
  const c = clamp(linear, 0, 1);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

export function rgbToLinearRgb(rgb: RgbTuple): LinearRgbTuple {
  return {
    r: srgbChannelToLinear(rgb.r / 255),
    g: srgbChannelToLinear(rgb.g / 255),
    b: srgbChannelToLinear(rgb.b / 255),
  };
}

export function linearRgbToRgb(lin: LinearRgbTuple): RgbTuple {
  return {
    r: Math.round(linearChannelToSrgb(lin.r) * 255),
    g: Math.round(linearChannelToSrgb(lin.g) * 255),
    b: Math.round(linearChannelToSrgb(lin.b) * 255),
  };
}

export function linearRgbToOklab(lin: LinearRgbTuple): OklabTuple {
  const l = 0.4122214708 * lin.r + 0.5363325363 * lin.g + 0.0514459929 * lin.b;
  const m = 0.2119034982 * lin.r + 0.6806995451 * lin.g + 0.1073969566 * lin.b;
  const s = 0.0883024619 * lin.r + 0.2817188376 * lin.g + 0.6299787005 * lin.b;

  const lRoot = Math.cbrt(Math.max(0, l));
  const mRoot = Math.cbrt(Math.max(0, m));
  const sRoot = Math.cbrt(Math.max(0, s));

  return {
    l: 0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot,
    a: 1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot,
    b: 0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot,
  };
}

export function oklabToLinearRgb(lab: OklabTuple): LinearRgbTuple {
  const lRoot = lab.l + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const mRoot = lab.l - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const sRoot = lab.l - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l = lRoot * lRoot * lRoot;
  const m = mRoot * mRoot * mRoot;
  const s = sRoot * sRoot * sRoot;

  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

export function oklabToOklch(lab: OklabTuple): OklchTuple {
  const c = Math.sqrt(lab.a * lab.a + lab.b * lab.b);
  const h = c < 1e-6 ? 0 : normalizeHue((Math.atan2(lab.b, lab.a) * 180) / Math.PI);
  return {
    l: clamp(lab.l, 0, 1),
    c: Math.max(0, c),
    h,
  };
}

export function oklchToOklab(lch: OklchTuple): OklabTuple {
  const hRad = (normalizeHue(lch.h) * Math.PI) / 180;
  return {
    l: clamp(lch.l, 0, 1),
    a: Math.max(0, lch.c) * Math.cos(hRad),
    b: Math.max(0, lch.c) * Math.sin(hRad),
  };
}

export function isLinearRgbInSrgbGamut(lin: LinearRgbTuple): boolean {
  return (
    lin.r >= -GAMUT_EPSILON &&
    lin.r <= 1 + GAMUT_EPSILON &&
    lin.g >= -GAMUT_EPSILON &&
    lin.g <= 1 + GAMUT_EPSILON &&
    lin.b >= -GAMUT_EPSILON &&
    lin.b <= 1 + GAMUT_EPSILON
  );
}

/**
 * Clamp OKLCH chroma via binary search while preserving exact lightness and hue
 * so the resulting color sits cleanly inside the sRGB display gamut.
 */
export function clampOklchToSrgb(tuple: OklchTuple): OklchTuple {
  const l = clamp(tuple.l, 0, 1);
  const h = normalizeHue(tuple.h);
  const targetC = clamp(tuple.c, 0, 0.4);

  if (l <= 0.0005 || l >= 0.9995 || targetC <= 0.0001) {
    return { l, c: 0, h };
  }

  const initialLin = oklabToLinearRgb(oklchToOklab({ l, c: targetC, h }));
  if (isLinearRgbInSrgbGamut(initialLin)) {
    return { l, c: targetC, h };
  }

  let lo = 0;
  let hi = targetC;
  for (let i = 0; i < 18; i += 1) {
    const mid = (lo + hi) * 0.5;
    const lin = oklabToLinearRgb(oklchToOklab({ l, c: mid, h }));
    if (isLinearRgbInSrgbGamut(lin)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return { l, c: lo, h };
}

export function hexToOklch(hex: string): OklchTuple | null {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  return oklabToOklch(linearRgbToOklab(rgbToLinearRgb(rgb)));
}

export function oklchToRgb(tuple: OklchTuple): RgbTuple {
  const safe = clampOklchToSrgb(tuple);
  return linearRgbToRgb(oklabToLinearRgb(oklchToOklab(safe)));
}

export function oklchToHex(tuple: OklchTuple): string {
  return rgbToHex(oklchToRgb(tuple));
}

export function formatOklch(tuple: OklchTuple, alpha?: number): string {
  const safe = clampOklchToSrgb(tuple);
  const l = safe.l.toFixed(4);
  const c = safe.c.toFixed(4);
  const h = safe.h.toFixed(1);
  if (typeof alpha === 'number' && alpha < 1) {
    return `oklch(${l} ${c} ${h} / ${clamp(alpha, 0, 1).toFixed(3)})`;
  }
  return `oklch(${l} ${c} ${h})`;
}

/**
 * WCAG 2.1 relative luminance in [0, 1].
 */
export function relativeLuminance(rgb: RgbTuple): number {
  const lin = rgbToLinearRgb(rgb);
  return 0.2126 * lin.r + 0.7152 * lin.g + 0.0722 * lin.b;
}

/**
 * WCAG 2.1 contrast ratio in [1, 21].
 */
export function contrastRatio(colorA: RgbTuple | string, colorB: RgbTuple | string): number {
  const rgbA = typeof colorA === 'string' ? hexToRgb(colorA) : colorA;
  const rgbB = typeof colorB === 'string' ? hexToRgb(colorB) : colorB;
  if (!rgbA || !rgbB) return 1;
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Automatically pick crisp dark ink (#060608) or crisp white (#FFFFFF)
 * guaranteeing WCAG AA+ (>= 4.5:1) contrast for any sRGB accent hue.
 */
export function pickContrastingForeground(bg: RgbTuple | string): {
  readonly hex: string;
  readonly ratio: number;
} {
  const rgb = typeof bg === 'string' ? hexToRgb(bg) : bg;
  if (!rgb) {
    return { hex: LIGHT_INK_HEX, ratio: 21 };
  }
  const darkRatio = contrastRatio(rgb, DARK_INK_HEX);
  const lightRatio = contrastRatio(rgb, LIGHT_INK_HEX);
  if (darkRatio >= lightRatio) {
    return { hex: DARK_INK_HEX, ratio: darkRatio };
  }
  return { hex: LIGHT_INK_HEX, ratio: lightRatio };
}

/**
 * Parametrically derive interactive accent states in OKLCH with guaranteed
 * sRGB gamut safety and WCAG AA+ foreground contrast.
 */
export function computeAccentScale(
  rawOklch: OklchTuple,
  colorScheme: 'dark' | 'light'
): ComputedAccentScale {
  // Keep lightness within a legible interactive band for dark vs daylight canvases
  const adjustedL =
    colorScheme === 'light'
      ? clamp(rawOklch.l > 0.72 ? rawOklch.l - 0.1 : rawOklch.l, 0.36, 0.72)
      : clamp(rawOklch.l < 0.48 ? 0.54 : rawOklch.l, 0.48, 0.82);

  const base = clampOklchToSrgb({
    l: adjustedL,
    c: clamp(rawOklch.c, 0.02, 0.32),
    h: normalizeHue(rawOklch.h),
  });

  const hover = clampOklchToSrgb({
    l: colorScheme === 'dark' ? clamp(base.l + 0.055, 0, 0.92) : clamp(base.l - 0.05, 0.25, 0.85),
    c: clamp(base.c * 1.04, 0, 0.34),
    h: base.h,
  });

  const active = clampOklchToSrgb({
    l: colorScheme === 'dark' ? clamp(base.l - 0.06, 0.25, 0.88) : clamp(base.l - 0.1, 0.2, 0.8),
    c: clamp(base.c * 0.96, 0, 0.34),
    h: base.h,
  });

  const accentRgb = oklchToRgb(base);
  const accentHex = rgbToHex(accentRgb);
  const fg = pickContrastingForeground(accentRgb);

  return {
    baseOklch: base,
    accent: formatOklch(base),
    accentHover: formatOklch(hover),
    accentActive: formatOklch(active),
    accentSubtle: formatOklch(base, colorScheme === 'dark' ? 0.16 : 0.12),
    accentBorder: formatOklch(base, colorScheme === 'dark' ? 0.44 : 0.38),
    accentForeground: fg.hex,
    accentHex,
    foregroundContrast: fg.ratio,
  };
}

function shiftSurfaceHex(hex: string, deltaL: number): string {
  const lch = hexToOklch(hex);
  if (!lch) return hex;
  return oklchToHex({
    l: clamp(lch.l + deltaL, 0.02, 0.98),
    c: clamp(lch.c * 0.92, 0, 0.12),
    h: lch.h,
  });
}

function hexWithAlpha(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return `rgba(10, 10, 12, ${alpha})`;
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clamp(alpha, 0, 1)})`;
}

/**
 * Derive clean theater-grade surface tokens synced live to Telegram WebApp themeParams.
 */
export function buildTelegramSurfaceTokens(
  tgTheme: TelegramThemeSnapshot | null
): SurfacePaletteTokens {
  if (!tgTheme) {
    return SURFACE_PALETTES.cinema;
  }

  const isLight = tgTheme.colorScheme === 'light';
  const fallback = isLight ? SURFACE_PALETTES.daylight : SURFACE_PALETTES.cinema;

  const bgCanvas = normalizeHex(tgTheme.bgColor ?? '') ?? fallback.bgCanvas;
  const bgPanel =
    normalizeHex(tgTheme.secondaryBgColor ?? tgTheme.sectionBgColor ?? '') ??
    shiftSurfaceHex(bgCanvas, isLight ? -0.02 : 0.04);
  const bgElevated = shiftSurfaceHex(bgPanel, isLight ? -0.04 : 0.05);
  const textPrimary = normalizeHex(tgTheme.textColor ?? '') ?? fallback.textPrimary;
  const textSecondary = normalizeHex(tgTheme.hintColor ?? '') ?? fallback.textSecondary;
  const textMuted = shiftSurfaceHex(textSecondary, isLight ? 0.1 : -0.1);
  const borderHairline =
    normalizeHex(tgTheme.sectionSeparatorColor ?? '') !== null
      ? hexWithAlpha(normalizeHex(tgTheme.sectionSeparatorColor ?? '')!, 0.35)
      : fallback.borderHairline;

  return {
    ...fallback,
    bgCanvas,
    bgPanel,
    bgElevated,
    bgOverlay: hexWithAlpha(bgCanvas, isLight ? 0.9 : 0.84),
    borderHairline,
    borderStrong: isLight ? 'rgba(12, 12, 16, 0.2)' : 'rgba(255, 255, 255, 0.18)',
    textPrimary,
    textSecondary,
    textMuted,
    colorScheme: isLight ? 'light' : 'dark',
  };
}

const DEFAULT_CUSTOM_ACCENT_HEX = '#E13B48';

export function resolveAccentOklch(
  accentPreset: AccentPresetId,
  customAccentHex: string,
  mode: ThemeSurfaceMode,
  tgTheme: TelegramThemeSnapshot | null
): OklchTuple {
  if (accentPreset === 'custom') {
    const normalizedCustom = normalizeHex(customAccentHex);
    const isDefaultOrEmpty =
      !customAccentHex.trim() || normalizedCustom === DEFAULT_CUSTOM_ACCENT_HEX;

    if (mode === 'telegram' && isDefaultOrEmpty && tgTheme?.buttonColor) {
      const fromTg = hexToOklch(tgTheme.buttonColor);
      if (fromTg) return fromTg;
    }

    const parsed = hexToOklch(customAccentHex);
    if (parsed) return parsed;

    if (mode === 'telegram' && tgTheme?.buttonColor) {
      const fromTg = hexToOklch(tgTheme.buttonColor);
      if (fromTg) return fromTg;
    }
  }

  const preset = ACCENT_PRESET_LIST.find((p) => p.id === accentPreset) ?? ACCENT_PRESET_LIST[0];
  return preset.oklch;
}

export function computeThemeBundle(
  mode: ThemeSurfaceMode,
  accentPreset: AccentPresetId,
  customAccentHex: string,
  tgTheme: TelegramThemeSnapshot | null
): ResolvedThemeBundle {
  const surface: SurfacePaletteTokens =
    mode === 'telegram'
      ? buildTelegramSurfaceTokens(tgTheme)
      : mode === 'daylight'
        ? SURFACE_PALETTES.daylight
        : SURFACE_PALETTES.cinema;

  const baseOklch = resolveAccentOklch(accentPreset, customAccentHex, mode, tgTheme);
  const accentScale = computeAccentScale(baseOklch, surface.colorScheme);

  const headerHex =
    mode === 'telegram'
      ? normalizeHex(tgTheme?.headerBgColor ?? '') ?? surface.bgCanvas
      : surface.bgCanvas;

  const variables: ComputedThemeVariables = {
    '--kadr-bg-canvas': surface.bgCanvas,
    '--kadr-bg-panel': surface.bgPanel,
    '--kadr-bg-elevated': surface.bgElevated,
    '--kadr-bg-overlay': surface.bgOverlay,
    '--kadr-border-hairline': surface.borderHairline,
    '--kadr-border-strong': surface.borderStrong,
    '--kadr-text-primary': surface.textPrimary,
    '--kadr-text-secondary': surface.textSecondary,
    '--kadr-text-muted': surface.textMuted,
    '--kadr-accent': accentScale.accent,
    '--kadr-accent-hover': accentScale.accentHover,
    '--kadr-accent-active': accentScale.accentActive,
    '--kadr-accent-subtle': accentScale.accentSubtle,
    '--kadr-accent-border': accentScale.accentBorder,
    '--kadr-accent-foreground': accentScale.accentForeground,
    '--kadr-status-ok': surface.statusOk,
    '--kadr-status-warn': surface.statusWarn,
    '--kadr-status-danger': surface.statusDanger,
    '--kadr-status-info': surface.statusInfo,
    '--kadr-voice-ring': surface.voiceRing,
  };

  return {
    mode,
    colorScheme: surface.colorScheme,
    accentPreset,
    accentOklch: accentScale.baseOklch,
    accentHex: accentScale.accentHex,
    foregroundContrast: accentScale.foregroundContrast,
    headerHex,
    backgroundHex: surface.bgCanvas,
    variables,
  };
}
