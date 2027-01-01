import type { SVGProps } from 'react';
import { getProviderById } from '../providers/registry';
import type { ProviderId } from '../providers/types';
import type { ReactionKind } from '../sync/types';
import { PROVIDER_BRAND_TOKENS } from '../theme/tokens';

export interface IconProps extends SVGProps<SVGSVGElement> {
  readonly size?: number;
}

function SvgIcon({
  size = 16,
  children,
  className,
  ...rest
}: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...rest}
    >
      {children}
    </svg>
  );
}

export function KadrMarkIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      {...props}
    >
      <rect
        x="2.5"
        y="4"
        width="19"
        height="16"
        rx="3"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path d="M6.5 4V20" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.45" />
      <path d="M17.5 4V20" stroke="currentColor" strokeWidth="1.5" strokeOpacity="0.45" />
      <path d="M10.5 9.25L15 12L10.5 14.75V9.25Z" fill="var(--kadr-accent)" />
    </svg>
  );
}

export function PlayIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polygon points="6 4 20 12 6 20 6 4" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function PauseIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
      <rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function VolumeIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </SvgIcon>
  );
}

export function VolumeMuteIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <line x1="22" y1="9" x2="16" y2="15" />
      <line x1="16" y1="9" x2="22" y2="15" />
    </SvgIcon>
  );
}

export function FullscreenIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M8 3H5a2 2 0 0 0-2 2v3" />
      <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
      <path d="M3 16v3a2 2 0 0 0 2 2h3" />
      <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
    </SvgIcon>
  );
}

export function ExitFullscreenIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 14h6v6" />
      <path d="M20 10h-6V4" />
      <path d="M14 10l7-7" />
      <path d="M3 21l7-7" />
    </SvgIcon>
  );
}

export function PipIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <rect x="11" y="11" width="7" height="5" rx="1" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function MicIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="9" y="2" width="6" height="11" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
    </SvgIcon>
  );
}

export function MicOffIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <line x1="2" y1="2" x2="22" y2="22" />
      <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
      <path d="M9 9v2a3 3 0 0 0 5.12 2.12" />
      <path d="M5 10a7 7 0 0 0 11.95 4.95" />
      <path d="M19 10a7 7 0 0 1-.48 2.55" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <line x1="8" y1="21" x2="16" y2="21" />
    </SvgIcon>
  );
}

export function ChatIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </SvgIcon>
  );
}

export function QueueIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <line x1="3" y1="6" x2="15" y2="6" />
      <line x1="3" y1="12" x2="15" y2="12" />
      <line x1="3" y1="18" x2="11" y2="18" />
      <polygon points="16 14 21 17 16 20 16 14" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function UsersIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </SvgIcon>
  );
}

export function SlidersIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <line x1="4" y1="21" x2="4" y2="14" />
      <line x1="4" y1="10" x2="4" y2="3" />
      <line x1="12" y1="21" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12" y2="3" />
      <line x1="20" y1="21" x2="20" y2="16" />
      <line x1="20" y1="12" x2="20" y2="3" />
      <line x1="1" y1="14" x2="7" y2="14" />
      <line x1="9" y1="8" x2="15" y2="8" />
      <line x1="17" y1="16" x2="23" y2="16" />
    </SvgIcon>
  );
}

export function ActivityIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </SvgIcon>
  );
}

export function LinkIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </SvgIcon>
  );
}

export function ShareIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
      <polyline points="16 6 12 2 8 6" />
      <line x1="12" y1="2" x2="12" y2="15" />
    </SvgIcon>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </SvgIcon>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polyline points="20 6 9 17 4 12" />
    </SvgIcon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </SvgIcon>
  );
}

export function SendIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </SvgIcon>
  );
}

export function PanelRightIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <line x1="15" y1="3" x2="15" y2="21" />
    </SvgIcon>
  );
}

export function HandPointerIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M4 4l7.07 17 2.51-7.39L21 11.07z" />
    </SvgIcon>
  );
}

export function FileVideoIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <polygon points="10 11 15 14 10 17 10 11" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function ScreenShareIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <line x1="8" y1="21" x2="16" y2="21" />
      <line x1="12" y1="17" x2="12" y2="21" />
      <polyline points="9 10 12 7 15 10" />
      <line x1="12" y1="7" x2="12" y2="13" />
    </SvgIcon>
  );
}

export function TimerIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle cx="12" cy="13" r="8" />
      <polyline points="12 9 12 13 15 15" />
      <line x1="9" y1="2" x2="15" y2="2" />
    </SvgIcon>
  );
}

export function SubtitlesIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <line x1="6" y1="12" x2="11" y2="12" />
      <line x1="14" y1="12" x2="18" y2="12" />
      <line x1="6" y1="16" x2="14" y2="16" />
      <line x1="17" y1="16" x2="18" y2="16" />
    </SvgIcon>
  );
}

export function RadioIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
      <path d="M16.24 7.76a6 6 0 0 1 0 8.49" />
      <path d="M7.76 16.24a6 6 0 0 1 0-8.49" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
      <path d="M4.93 19.07a10 10 0 0 1 0-14.14" />
    </SvgIcon>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </SvgIcon>
  );
}

export function GripVerticalIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <circle cx="9" cy="6" r="1" fill="currentColor" />
      <circle cx="15" cy="6" r="1" fill="currentColor" />
      <circle cx="9" cy="12" r="1" fill="currentColor" />
      <circle cx="15" cy="12" r="1" fill="currentColor" />
      <circle cx="9" cy="18" r="1" fill="currentColor" />
      <circle cx="15" cy="18" r="1" fill="currentColor" />
    </SvgIcon>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </SvgIcon>
  );
}

export function SkipForwardIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polygon points="5 4 15 12 5 20 5 4" />
      <line x1="19" y1="5" x2="19" y2="19" />
    </SvgIcon>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </SvgIcon>
  );
}

export function ShieldCheckIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <polyline points="9 12 11 14 15 10" />
    </SvgIcon>
  );
}

export function LogOutIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </SvgIcon>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </SvgIcon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </SvgIcon>
  );
}

export function ChevronUpIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polyline points="18 15 12 9 6 15" />
    </SvgIcon>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <polyline points="6 9 12 15 18 9" />
    </SvgIcon>
  );
}

export function AspectIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M7 9v2h2" />
      <path d="M17 15v-2h-2" />
    </SvgIcon>
  );
}

export function EditIcon(props: IconProps) {
  return (
    <SvgIcon {...props}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </SvgIcon>
  );
}

/**
 * Custom crisp vector reaction icons (zero emojis).
 */
export function ReactionIcon({
  kind,
  size = 16,
  className,
}: {
  readonly kind: ReactionKind;
  readonly size?: number;
  readonly className?: string;
}) {
  switch (kind) {
    case 'applause':
      return (
        <SvgIcon size={size} className={className}>
          <path d="M8 13l-2.5-2.5a1.5 1.5 0 0 1 2.12-2.12L10 10.75" />
          <path d="M10.5 10.5L8.2 8.2a1.5 1.5 0 0 1 2.12-2.12L13 8.75" />
          <path d="M13 8.75l-1.5-1.5a1.5 1.5 0 0 1 2.12-2.12L18 9.5a5 5 0 0 1 0 7.07l-.5.5a5 5 0 0 1-7.07 0L6.5 13.14" />
          <path d="M5 4l1 2" />
          <path d="M9 2v2" />
        </SvgIcon>
      );
    case 'laugh':
      return (
        <SvgIcon size={size} className={className}>
          <circle cx="12" cy="12" r="9" />
          <path d="M8 13.5c1 2.2 2.5 3.2 4 3.2s3-1 4-3.2H8z" />
          <path d="M8.5 9.5l1.5-1 1 1" />
          <path d="M13 9.5l1-1 1.5 1" />
        </SvgIcon>
      );
    case 'shock':
      return (
        <SvgIcon size={size} className={className}>
          <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
        </SvgIcon>
      );
    case 'fire':
      return (
        <SvgIcon size={size} className={className}>
          <path d="M12 2c.5 3.5-2 5.5-2 8.5a3 3 0 0 0 6 0c0-1.5-.8-2.8-1.5-4C17.5 8 19 10.7 19 13.5a7 7 0 0 1-14 0C5 9.5 8.5 6.5 12 2z" />
        </SvgIcon>
      );
    case 'heart':
      return (
        <SvgIcon size={size} className={className}>
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
        </SvgIcon>
      );
  }
}

export function ProviderBrandIcon({
  providerId,
  size = 14,
  colored = true,
  className,
}: {
  readonly providerId: ProviderId;
  readonly size?: number;
  readonly colored?: boolean;
  readonly className?: string;
}) {
  const plugin = getProviderById(providerId);
  const token = PROVIDER_BRAND_TOKENS[providerId];
  const color = colored ? (token?.oklch ?? plugin?.brandColor ?? 'currentColor') : 'currentColor';

  if (!plugin) {
    return <LinkIcon size={size} className={className} style={{ color }} />;
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={plugin.iconViewBox ?? '0 0 24 24'}
      fill="currentColor"
      aria-hidden="true"
      className={className}
      style={{ color }}
    >
      <path d={plugin.iconSvgPath} />
    </svg>
  );
}
