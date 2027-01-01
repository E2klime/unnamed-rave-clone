import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import {
  ACCENT_PRESET_LIST,
  hexToOklch,
  isValidHex,
  oklchToHex,
  useTheme,
} from '../../theme';
import { CheckIcon, SlidersIcon } from '../icons';

export interface AccentPickerProps {
  readonly compact?: boolean;
}

export function AccentPicker({ compact = false }: AccentPickerProps) {
  const { t } = useI18n();
  const {
    bundle,
    accentPreset,
    customAccentHex,
    setAccentPreset,
    setCustomAccentHex,
  } = useTheme();

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState(customAccentHex);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setHexDraft(customAccentHex);
  }, [customAccentHex]);

  useEffect(() => {
    if (!popoverOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setPopoverOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [popoverOpen]);

  const currentOklch = hexToOklch(customAccentHex) ?? bundle.accentOklch;

  const updateOklchChannel = (channel: 'l' | 'c' | 'h', value: number) => {
    const next = {
      l: channel === 'l' ? value : currentOklch.l,
      c: channel === 'c' ? value : currentOklch.c,
      h: channel === 'h' ? value : currentOklch.h,
    };
    const hex = oklchToHex(next);
    setHexDraft(hex);
    setCustomAccentHex(hex);
  };

  return (
    <div ref={containerRef} className="relative inline-flex items-center gap-1.5 flex-wrap">
      {ACCENT_PRESET_LIST.map((preset) => {
        const selected = accentPreset === preset.id;
        const name = t(preset.labelKey);
        return (
          <button
            key={preset.id}
            type="button"
            title={name}
            aria-label={t('a11y.accentSwatch', { name })}
            aria-pressed={selected}
            onClick={() => setAccentPreset(preset.id)}
            className={`relative inline-flex items-center justify-center rounded-full kadr-transition-fast cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kadr-accent)] ${
              compact ? 'h-5 w-5' : 'h-6 w-6'
            } ${
              selected
                ? 'ring-2 ring-[var(--kadr-text-primary)] ring-offset-2 ring-offset-[var(--kadr-bg-canvas)]'
                : 'opacity-85 hover:opacity-100'
            }`}
            style={{
              backgroundColor: `oklch(${preset.oklch.l} ${preset.oklch.c} ${preset.oklch.h})`,
            }}
          >
            {selected ? (
              <CheckIcon
                size={compact ? 11 : 12}
                style={{ color: bundle.variables['--kadr-accent-foreground'] }}
              />
            ) : null}
          </button>
        );
      })}

      {/* Custom Hex / OKLCH picker trigger */}
      <button
        type="button"
        title={t('theme.accent.custom')}
        aria-label={t('a11y.accentSwatch', { name: t('theme.accent.custom') })}
        aria-expanded={popoverOpen}
        onClick={() => setPopoverOpen((v) => !v)}
        className={`inline-flex items-center justify-center rounded-full border kadr-transition-fast cursor-pointer ${
          compact ? 'h-5 w-5' : 'h-6 w-6'
        } ${
          accentPreset === 'custom'
            ? 'ring-2 ring-[var(--kadr-text-primary)] ring-offset-2 ring-offset-[var(--kadr-bg-canvas)] border-transparent'
            : 'border-[var(--kadr-border-strong)] bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)]'
        }`}
        style={
          accentPreset === 'custom'
            ? {
                backgroundColor: bundle.accentHex,
                color: bundle.variables['--kadr-accent-foreground'],
              }
            : undefined
        }
      >
        <SlidersIcon size={compact ? 10 : 12} />
      </button>

      {popoverOpen ? (
        <div className="absolute right-0 top-full mt-2 z-40 w-64 rounded-lg bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-3 space-y-2.5 shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--kadr-text-primary)]">
              {t('theme.customHexLabel')}
            </span>
            <span className="tabular-nums text-[10px] px-1.5 py-0.5 rounded bg-[var(--kadr-bg-elevated)] border border-[var(--kadr-border-hairline)] text-[var(--kadr-text-secondary)]">
              {bundle.foregroundContrast.toFixed(1)}:1 AA+
            </span>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="color"
              value={bundle.accentHex}
              onChange={(e) => {
                setHexDraft(e.target.value.toUpperCase());
                setCustomAccentHex(e.target.value);
              }}
              aria-label={t('theme.customHexLabel')}
              className="h-8 w-9 shrink-0 rounded border border-[var(--kadr-border-strong)] bg-transparent cursor-pointer"
            />
            <input
              type="text"
              value={hexDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setHexDraft(raw);
                if (isValidHex(raw)) {
                  setCustomAccentHex(raw);
                }
              }}
              placeholder="#E13B48"
              maxLength={7}
              className="tabular-nums min-w-0 flex-1 h-8 px-2 rounded bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)] focus:outline-none focus:border-[var(--kadr-accent)]"
            />
          </div>

          <div className="space-y-1.5 pt-1 border-t border-[var(--kadr-border-hairline)]">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--kadr-text-secondary)]">OKLCH L</span>
              <span className="tabular-nums text-[var(--kadr-text-muted)]">
                {currentOklch.l.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.38}
              max={0.82}
              step={0.01}
              value={currentOklch.l}
              onChange={(e) => updateOklchChannel('l', Number(e.target.value))}
              className="kadr-range w-full"
            />

            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--kadr-text-secondary)]">OKLCH C</span>
              <span className="tabular-nums text-[var(--kadr-text-muted)]">
                {currentOklch.c.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.03}
              max={0.3}
              step={0.01}
              value={Math.min(0.3, currentOklch.c)}
              onChange={(e) => updateOklchChannel('c', Number(e.target.value))}
              className="kadr-range w-full"
            />

            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--kadr-text-secondary)]">OKLCH H</span>
              <span className="tabular-nums text-[var(--kadr-text-muted)]">
                {Math.round(currentOklch.h)}°
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={359}
              step={1}
              value={Math.round(currentOklch.h)}
              onChange={(e) => updateOklchChannel('h', Number(e.target.value))}
              className="kadr-range w-full"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
