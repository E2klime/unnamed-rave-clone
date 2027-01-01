export type PlatformKind = 'telegram' | 'web-pwa' | 'tauri';

export interface SafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface ViewportMetrics {
  readonly width: number;
  readonly height: number;
  readonly stableHeight: number;
  readonly visualViewportHeight: number;
  readonly visualViewportOffsetTop: number;
  readonly keyboardInsetBottom: number;
  readonly isKeyboardOpen: boolean;
  readonly isFullscreen: boolean;
  readonly isLandscape: boolean;
  readonly safeArea: SafeAreaInsets;
  readonly contentSafeArea: SafeAreaInsets;
}

export interface PeerIdentity {
  readonly peerId: string;
  readonly publicKeyHex: string;
  readonly displayName: string;
  readonly username?: string;
  readonly avatarUrl?: string;
  readonly avatarHue: number;
  readonly telegramUserId?: number;
  readonly telegramInitDataRaw?: string;
  readonly isVerifiedTelegram: boolean;
  readonly languageCode?: string;
  readonly platform: PlatformKind;
}

export interface RoomInvitePayload {
  /** Room identifier strictly restricted to [A-Za-z0-9_-] */
  readonly roomId: string;
  /** Unpadded Base64URL secret strictly restricted to [A-Za-z0-9_-] */
  readonly roomSecret: string;
}

export type HapticImpactStyle =
  | 'light'
  | 'medium'
  | 'heavy'
  | 'rigid'
  | 'soft'
  | 'selection';

export interface TelegramThemeSnapshot {
  readonly colorScheme: 'dark' | 'light';
  readonly bgColor?: string;
  readonly secondaryBgColor?: string;
  readonly headerBgColor?: string;
  readonly textColor?: string;
  readonly hintColor?: string;
  readonly linkColor?: string;
  readonly buttonColor?: string;
  readonly buttonTextColor?: string;
  readonly sectionBgColor?: string;
  readonly sectionSeparatorColor?: string;
}

export interface MediaSessionSnapshot {
  readonly title: string;
  readonly artist?: string;
  readonly album?: string;
  readonly artworkUrl?: string;
  readonly playbackState: 'none' | 'paused' | 'playing';
  readonly duration?: number;
  readonly position?: number;
  readonly playbackRate?: number;
}

export interface MediaSessionActionHandlers {
  readonly onPlay?: () => void;
  readonly onPause?: () => void;
  readonly onSeekBackward?: (offsetSeconds: number) => void;
  readonly onSeekForward?: (offsetSeconds: number) => void;
  readonly onSeekTo?: (seconds: number) => void;
  readonly onNextTrack?: () => void;
  readonly onPreviousTrack?: () => void;
}

export interface NetworkSaveDataInfo {
  readonly saveData: boolean;
  readonly effectiveType: 'slow-2g' | '2g' | '3g' | '4g' | 'unknown';
  readonly downlinkMbps?: number;
  readonly rttMs?: number;
  readonly isMeteredLikely: boolean;
}

export type PlatformLifecycleState = 'active' | 'background' | 'minimized';

export interface ShareLinkOptions {
  readonly tmaBot?: string;
  readonly tmaApp?: string;
  readonly webOrigin?: string;
}

export interface RoomShareLinks {
  readonly webUrl: string;
  readonly telegramUrl: string;
  readonly startAppParam: string;
}

export interface PlatformBridge {
  readonly kind: PlatformKind;
  init(): Promise<void>;
  destroy(): void;
  getIdentity(): Promise<PeerIdentity>;
  updateDisplayName(name: string): Promise<PeerIdentity>;
  signPayload(bytes: Uint8Array): Promise<Uint8Array>;
  verifySignature(publicKeyHex: string, bytes: Uint8Array, signature: Uint8Array): Promise<boolean>;
  detectPreferredLocale(): 'en' | 'ru';
  getInitialInvite(): RoomInvitePayload | null;
  buildShareLinks(invite: RoomInvitePayload, options?: ShareLinkOptions): RoomShareLinks;
  shareInvite(invite: RoomInvitePayload, text: string, options?: ShareLinkOptions): Promise<boolean>;
  copyText(text: string): Promise<boolean>;
  openExternalLink(url: string): void;
  getViewportMetrics(): ViewportMetrics;
  onViewportChange(cb: (metrics: ViewportMetrics) => void): () => void;
  getLifecycleState(): PlatformLifecycleState;
  onLifecycleChange(cb: (state: PlatformLifecycleState) => void): () => void;
  getTelegramTheme(): TelegramThemeSnapshot | null;
  onTelegramThemeChange(cb: (theme: TelegramThemeSnapshot | null) => void): () => void;
  setChromeColors(headerHex: string, backgroundHex: string): void;
  setBackButton(visible: boolean, onClick?: () => void): () => void;
  triggerHaptic(style: HapticImpactStyle): void;
  requestFullscreen(element?: HTMLElement | null): Promise<boolean>;
  exitFullscreen(): Promise<void>;
  lockOrientation(mode: 'landscape' | 'portrait' | 'unlock'): Promise<boolean>;
  setWakeLock(active: boolean): Promise<boolean>;
  updateMediaSession(snapshot: MediaSessionSnapshot, handlers?: MediaSessionActionHandlers): void;
  getNetworkInfo(): NetworkSaveDataInfo;
  onNetworkInfoChange(cb: (info: NetworkSaveDataInfo) => void): () => void;
  supportsDisplayCapture(): boolean;
  supportsAlwaysOnTop(): boolean;
  setAlwaysOnTop?(enabled: boolean): Promise<boolean>;
}
