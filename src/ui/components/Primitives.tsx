import {
  Component,
  useEffect,
  type ButtonHTMLAttributes,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { useI18n } from '../../i18n';
import { CloseIcon } from '../icons';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md';

export interface KadrButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly active?: boolean;
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-7 px-2 text-xs gap-1',
  sm: 'h-8 px-2.5 text-xs gap-1.5',
  md: 'h-9 px-3.5 text-sm gap-2',
};

export function KadrButton({
  variant = 'secondary',
  size = 'sm',
  active = false,
  className = '',
  disabled,
  children,
  ...rest
}: KadrButtonProps) {
  const variantClasses = (() => {
    switch (variant) {
      case 'primary':
        return 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] hover:bg-[var(--kadr-accent-hover)] active:bg-[var(--kadr-accent-active)] border border-transparent font-medium';
      case 'danger':
        return 'bg-[color-mix(in_oklch,var(--kadr-status-danger)_18%,transparent)] text-[var(--kadr-status-danger)] border border-[color-mix(in_oklch,var(--kadr-status-danger)_42%,transparent)] hover:bg-[color-mix(in_oklch,var(--kadr-status-danger)_26%,transparent)] font-medium';
      case 'ghost':
        return active
          ? 'bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)] border border-[var(--kadr-accent-border)]'
          : 'bg-transparent text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] hover:bg-[var(--kadr-bg-elevated)] border border-transparent';
      case 'secondary':
      default:
        return active
          ? 'bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)] border border-[var(--kadr-accent-border)] font-medium'
          : 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)] hover:border-[var(--kadr-border-strong)] border border-[var(--kadr-border-hairline)]';
    }
  })();

  return (
    <button
      type="button"
      disabled={disabled}
      className={`inline-flex items-center justify-center rounded-md whitespace-nowrap select-none kadr-transition-fast cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--kadr-accent)] ${SIZE_CLASSES[size]} ${variantClasses} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface KadrSwitchProps {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
}

export function KadrSwitch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
}: KadrSwitchProps) {
  return (
    <label
      className={`flex items-start justify-between gap-3 py-1.5 select-none ${
        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
      }`}
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-[var(--kadr-text-primary)] leading-snug">
          {label}
        </span>
        {description ? (
          <span className="block text-[11px] text-[var(--kadr-text-muted)] leading-snug mt-0.5">
            {description}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => !disabled && onChange(!checked)}
        className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border kadr-transition-fast focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--kadr-accent)] ${
          checked
            ? 'bg-[var(--kadr-accent)] border-transparent'
            : 'bg-[var(--kadr-bg-elevated)] border-[var(--kadr-border-strong)]'
        }`}
      >
        <span
          className={`inline-block h-3.5 w-3.5 rounded-full kadr-transition-fast ${
            checked
              ? 'translate-x-[17px] bg-[var(--kadr-accent-foreground)]'
              : 'translate-x-[2px] bg-[var(--kadr-text-secondary)]'
          }`}
        />
      </button>
    </label>
  );
}

export interface KadrSliderProps {
  readonly label: string;
  readonly description?: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly valueDisplay: string;
  readonly onChange: (value: number) => void;
  readonly onReset?: () => void;
  readonly disabled?: boolean;
}

export function KadrSlider({
  label,
  description,
  value,
  min,
  max,
  step = 1,
  valueDisplay,
  onChange,
  onReset,
  disabled = false,
}: KadrSliderProps) {
  const { t } = useI18n();
  return (
    <div className={`py-1.5 ${disabled ? 'opacity-50' : ''}`}>
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-[13px] font-medium text-[var(--kadr-text-primary)] truncate">
          {label}
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="tabular-nums text-[11px] text-[var(--kadr-text-secondary)]">
            {valueDisplay}
          </span>
          {onReset ? (
            <button
              type="button"
              disabled={disabled}
              onClick={onReset}
              className="text-[10px] text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] underline underline-offset-2 cursor-pointer"
            >
              {t('common.reset')}
            </button>
          ) : null}
        </div>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="kadr-range w-full"
      />
      {description ? (
        <p className="text-[11px] text-[var(--kadr-text-muted)] leading-snug mt-0.5">
          {description}
        </p>
      ) : null}
    </div>
  );
}

export interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly badge?: number;
}

export interface KadrSegmentedProps<T extends string> {
  readonly options: readonly SegmentedOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly size?: 'xs' | 'sm';
  readonly disabled?: boolean;
  readonly className?: string;
}

export function KadrSegmented<T extends string>({
  options,
  value,
  onChange,
  size = 'sm',
  disabled = false,
  className = '',
}: KadrSegmentedProps<T>) {
  return (
    <div
      role="tablist"
      className={`inline-flex items-center rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-0.5 gap-0.5 ${className}`}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={disabled}
            onClick={() => !disabled && onChange(opt.value)}
            className={`min-w-0 flex-1 inline-flex items-center justify-center gap-1 rounded-[5px] kadr-transition-fast cursor-pointer disabled:cursor-not-allowed truncate ${
              size === 'xs' ? 'h-6 px-2 text-[11px]' : 'h-7 px-2.5 text-xs'
            } ${
              selected
                ? 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)] font-medium border border-[var(--kadr-border-strong)]'
                : 'text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] border border-transparent'
            }`}
          >
            <span className="truncate">{opt.label}</span>
            {typeof opt.badge === 'number' && opt.badge > 0 ? (
              <span className="tabular-nums text-[10px] px-1 rounded bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)]">
                {opt.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export interface KadrAvatarProps {
  readonly name: string;
  readonly hue: number;
  readonly avatarUrl?: string;
  readonly size?: 'xs' | 'sm' | 'md';
  readonly speaking?: boolean;
}

const AVATAR_SIZES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-5 w-5 text-[9px]',
  sm: 'h-7 w-7 text-[11px]',
  md: 'h-8 w-8 text-xs',
};

function extractInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function KadrAvatar({
  name,
  hue,
  avatarUrl,
  size = 'sm',
  speaking = false,
}: KadrAvatarProps) {
  const safeHue = Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : 210;
  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none overflow-hidden kadr-transition-fast ${
        AVATAR_SIZES[size]
      } ${speaking ? 'kadr-voice-active' : 'border border-[var(--kadr-border-strong)]'}`}
      style={{
        backgroundColor: avatarUrl ? undefined : `oklch(0.46 0.13 ${safeHue})`,
        color: '#FFFFFF',
      }}
    >
      {avatarUrl ? (
        <img
          src={avatarUrl}
          alt={name}
          className="h-full w-full object-cover"
          referrerPolicy="no-referrer"
        />
      ) : (
        extractInitials(name)
      )}
    </span>
  );
}

export interface KadrModalProps {
  readonly open: boolean;
  readonly title: string;
  readonly subtitle?: string;
  readonly onClose: () => void;
  readonly maxWidthClass?: string;
  readonly children: ReactNode;
}

export function KadrModal({
  open,
  title,
  subtitle,
  onClose,
  maxWidthClass = 'max-w-md',
  children,
}: KadrModalProps) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full ${maxWidthClass} rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] overflow-hidden flex flex-col max-h-[88dvh]`}
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-[var(--kadr-border-hairline)]">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[var(--kadr-text-primary)] truncate">
              {title}
            </h2>
            {subtitle ? (
              <p className="text-xs text-[var(--kadr-text-secondary)] mt-0.5 leading-snug">
                {subtitle}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('a11y.closeModal')}
            className="p-1 rounded-md text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] hover:bg-[var(--kadr-bg-elevated)] kadr-transition-fast cursor-pointer shrink-0"
          >
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="p-4 overflow-y-auto kadr-scroll">{children}</div>
      </div>
    </div>
  );
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
  readonly message: string;
}

export interface KadrErrorBoundaryProps {
  readonly children: ReactNode;
  readonly onReset?: () => void;
}

function ErrorFallbackView({
  message,
  onReset,
}: {
  readonly message: string;
  readonly onReset: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="h-full w-full flex items-center justify-center p-6 bg-[var(--kadr-bg-canvas)] text-[var(--kadr-text-primary)]">
      <div className="w-full max-w-sm rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-5 space-y-3">
        <div className="text-sm font-semibold text-[var(--kadr-status-danger)]">
          {t('errors.generic')}
        </div>
        <p className="text-xs text-[var(--kadr-text-secondary)] break-words font-mono bg-[var(--kadr-bg-canvas)] p-2.5 rounded border border-[var(--kadr-border-hairline)]">
          {message || t('errors.generic')}
        </p>
        <div className="flex justify-end">
          <KadrButton variant="primary" size="sm" onClick={onReset}>
            {t('common.retry')}
          </KadrButton>
        </div>
      </div>
    </div>
  );
}

export class KadrErrorBoundary extends Component<KadrErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '',
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error is captured into fallback UI state cleanly.
  }

  private handleReset = (): void => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render(): ReactNode {
    if (this.state.hasError) {
      return <ErrorFallbackView message={this.state.message} onReset={this.handleReset} />;
    }
    return this.props.children;
  }
}
