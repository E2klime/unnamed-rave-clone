import { buildRoomShareLinks, decodeStartAppParam, parseWebLocation } from './deeplink';
import { type StoredTelegramUserBinding } from './storage';
import type {
  HapticImpactStyle,
  PeerIdentity,
  PlatformKind,
  PlatformLifecycleState,
  RoomInvitePayload,
  SafeAreaInsets,
  ShareLinkOptions,
  TelegramThemeSnapshot,
  ViewportMetrics,
} from './types';
import { detectBrowserLocale, isSafeExternalUrl, WebPWABridge } from './web-pwa';
import type { KadrStorage } from './storage';

/**
 * Typed interface for Telegram WebApp SDK (Bot API v7.7 / v8.0+).
 */
export interface TelegramWebAppUser {
  readonly id: number;
  readonly first_name: string;
  readonly last_name?: string;
  readonly username?: string;
  readonly language_code?: string;
  readonly photo_url?: string;
  readonly is_premium?: boolean;
}

export interface TelegramWebAppThemeParams {
  readonly bg_color?: string;
  readonly text_color?: string;
  readonly hint_color?: string;
  readonly link_color?: string;
  readonly button_color?: string;
  readonly button_text_color?: string;
  readonly secondary_bg_color?: string;
  readonly header_bg_color?: string;
  readonly section_bg_color?: string;
  readonly section_separator_color?: string;
}

export interface TelegramSafeAreaInset {
  readonly top?: number;
  readonly bottom?: number;
  readonly left?: number;
  readonly right?: number;
}

export interface TelegramBackButton {
  isVisible: boolean;
  show(): void;
  hide(): void;
  onClick(callback: () => void): void;
  offClick(callback: () => void): void;
}

export interface TelegramHapticFeedback {
  impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
  notificationOccurred(type: 'error' | 'success' | 'warning'): void;
  selectionChanged(): void;
}

export interface TelegramWebAppApi {
  readonly initData?: string;
  readonly initDataUnsafe?: {
    readonly user?: TelegramWebAppUser;
    readonly start_param?: string;
    readonly auth_date?: number;
    readonly hash?: string;
  };
  readonly version?: string;
  readonly platform?: string;
  readonly colorScheme?: 'dark' | 'light';
  readonly themeParams?: TelegramWebAppThemeParams;
  readonly isExpanded?: boolean;
  readonly isFullscreen?: boolean;
  readonly isActive?: boolean;
  readonly viewportHeight?: number;
  readonly viewportStableHeight?: number;
  readonly safeAreaInset?: TelegramSafeAreaInset;
  readonly contentSafeAreaInset?: TelegramSafeAreaInset;
  readonly BackButton?: TelegramBackButton;
  readonly HapticFeedback?: TelegramHapticFeedback;
  ready(): void;
  expand(): void;
  close(): void;
  disableVerticalSwipes?(): void;
  enableVerticalSwipes?(): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  requestFullscreen?(): void;
  exitFullscreen?(): void;
  lockOrientation?(): void;
  unlockOrientation?(): void;
  openLink?(url: string, options?: { try_instant_view?: boolean }): void;
  openTelegramLink?(url: string): void;
  switchInlineQuery?(query: string, chooseChatTypes?: readonly string[]): void;
  onEvent?(eventType: string, eventHandler: (...args: unknown[]) => void): void;
  offEvent?(eventType: string, eventHandler: (...args: unknown[]) => void): void;
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebAppApi;
    };
  }
}

export interface TelegramBridgeOptions {
  readonly storage?: KadrStorage;
  /** Enable simulated TMA environment (`?tma_sim=1`) for desktop browser preview. */
  readonly simulated?: boolean;
}

function getNativeWebApp(): TelegramWebAppApi | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const wa = window.Telegram?.WebApp;
  if (!wa) {
    return null;
  }
  // Real Telegram clients populate initData, platform (non-'unknown'), or initDataUnsafe.user
  const hasSignals =
    Boolean(wa.initData && wa.initData.length > 0) ||
    Boolean(wa.initDataUnsafe?.user) ||
    Boolean(wa.initDataUnsafe?.start_param) ||
    Boolean(wa.platform && wa.platform !== 'unknown');
  return hasSignals ? wa : null;
}

export function isTelegramMiniAppEnvironment(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (getNativeWebApp()) {
    return true;
  }
  const search = window.location.search ?? '';
  const hash = window.location.hash ?? '';
  return (
    search.includes('tgWebAppData=') ||
    search.includes('tgWebAppPlatform=') ||
    hash.includes('tgWebAppData=') ||
    hash.includes('tgWebAppPlatform=')
  );
}

export function isTelegramSimulationRequested(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  const flag = params.get('tma_sim');
  return flag === '1' || flag === 'true';
}

function normalizeInset(raw?: TelegramSafeAreaInset): SafeAreaInsets {
  return {
    top: Math.max(0, Math.round(raw?.top ?? 0)),
    right: Math.max(0, Math.round(raw?.right ?? 0)),
    bottom: Math.max(0, Math.round(raw?.bottom ?? 0)),
    left: Math.max(0, Math.round(raw?.left ?? 0)),
  };
}

function extractTelegramTheme(wa: TelegramWebAppApi | null, simulated: boolean): TelegramThemeSnapshot {
  if (!wa && simulated) {
    return {
      colorScheme: 'dark',
      bgColor: '#0A0A0C',
      secondaryBgColor: '#121216',
      headerBgColor: '#0A0A0C',
      textColor: '#F4F4F6',
      hintColor: '#8E8E9B',
      linkColor: '#3B7BFF',
      buttonColor: '#E13B48',
      buttonTextColor: '#FFFFFF',
      sectionBgColor: '#121216',
      sectionSeparatorColor: 'rgba(255,255,255,0.08)',
    };
  }
  const tp = wa?.themeParams ?? {};
  return {
    colorScheme: wa?.colorScheme === 'light' ? 'light' : 'dark',
    bgColor: tp.bg_color,
    secondaryBgColor: tp.secondary_bg_color,
    headerBgColor: tp.header_bg_color,
    textColor: tp.text_color,
    hintColor: tp.hint_color,
    linkColor: tp.link_color,
    buttonColor: tp.button_color,
    buttonTextColor: tp.button_text_color,
    sectionBgColor: tp.section_bg_color,
    sectionSeparatorColor: tp.section_separator_color,
  };
}

function mapTelegramUser(user?: TelegramWebAppUser): StoredTelegramUserBinding | undefined {
  if (!user || typeof user.id !== 'number') {
    return undefined;
  }
  return {
    id: user.id,
    firstName: user.first_name,
    lastName: user.last_name,
    username: user.username,
    photoUrl: user.photo_url,
    languageCode: user.language_code,
  };
}

function parseStartParamFromUrl(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const searchParams = new URLSearchParams(window.location.search);
  const fromSearch = searchParams.get('tgWebAppStartParam') ?? searchParams.get('startapp');
  if (fromSearch) {
    return fromSearch;
  }
  const hashRaw = window.location.hash.startsWith('#')
    ? window.location.hash.slice(1)
    : window.location.hash;
  const hashParams = new URLSearchParams(hashRaw);
  return hashParams.get('tgWebAppStartParam') ?? hashParams.get('startapp');
}

export class TelegramBridge extends WebPWABridge {
  override readonly kind: PlatformKind = 'telegram';

  private readonly simulated: boolean;
  private webApp: TelegramWebAppApi | null;
  private telegramTheme: TelegramThemeSnapshot | null = null;
  private tgCleanupFns: Array<() => void> = [];
  private activeBackHandler: (() => void) | null = null;

  constructor(options: TelegramBridgeOptions = {}) {
    super(options.storage);
    this.simulated = Boolean(options.simulated);
    this.webApp = getNativeWebApp();
    this.telegramTheme = extractTelegramTheme(this.webApp, this.simulated);
  }

  isSimulated(): boolean {
    return this.simulated && !this.webApp;
  }

  override async init(): Promise<void> {
    if (this.initialized) {
      return;
    }

    this.webApp = getNativeWebApp();
    const wa = this.webApp;

    const tgUser = mapTelegramUser(wa?.initDataUnsafe?.user);
    const initDataRaw = wa?.initData && wa.initData.length > 0 ? wa.initData : undefined;

    await super.init();

    await this.identityManager.initialize({
      platform: 'telegram',
      telegramUser: tgUser,
      telegramInitDataRaw: initDataRaw,
      // Cryptographic verification completes when micro-signaling verifies initData HMAC
      isVerifiedTelegram: false,
    });

    if (wa) {
      try {
        wa.ready();
        wa.expand();
        wa.disableVerticalSwipes?.();
        wa.setHeaderColor?.('#0A0A0C');
        wa.setBackgroundColor?.('#0A0A0C');
      } catch {
        // Older Telegram clients may not implement all v8 methods
      }

      if (wa.isActive === false) {
        this.setLifecycleState('minimized');
      }

      const registerTgEvent = (eventName: string, handler: (...args: unknown[]) => void) => {
        if (!wa.onEvent) {
          return;
        }
        try {
          wa.onEvent(eventName, handler);
          this.tgCleanupFns.push(() => {
            try {
              wa.offEvent?.(eventName, handler);
            } catch {
              // Ignore offEvent errors
            }
          });
        } catch {
          // Unsupported event name
        }
      };

      const onViewportEvent = () => this.updateViewportMetrics();
      const onThemeEvent = () => {
        this.telegramTheme = extractTelegramTheme(this.webApp, this.simulated);
        for (const cb of this.themeListeners) {
          cb(this.telegramTheme);
        }
      };
      // Telegram v8+ activated / deactivated lifecycle (minimized to bottom bar without killing sync/voice)
      const onActivated = () => this.setLifecycleState('active');
      const onDeactivated = () => this.setLifecycleState('minimized');

      registerTgEvent('viewportChanged', onViewportEvent);
      registerTgEvent('safeAreaChanged', onViewportEvent);
      registerTgEvent('contentSafeAreaChanged', onViewportEvent);
      registerTgEvent('fullscreenChanged', onViewportEvent);
      registerTgEvent('themeChanged', onThemeEvent);
      registerTgEvent('activated', onActivated);
      registerTgEvent('deactivated', onDeactivated);
    }

    this.telegramTheme = extractTelegramTheme(wa, this.simulated);
    this.updateViewportMetrics();
  }

  override destroy(): void {
    this.clearActiveBackButton();
    for (const fn of this.tgCleanupFns) {
      try {
        fn();
      } catch {
        // Ignore teardown errors
      }
    }
    this.tgCleanupFns = [];
    super.destroy();
  }

  protected override computeViewportMetrics(): ViewportMetrics {
    const base = super.computeViewportMetrics();
    const wa = this.webApp;

    const stableHeight =
      typeof wa?.viewportStableHeight === 'number' && wa.viewportStableHeight > 0
        ? Math.round(wa.viewportStableHeight)
        : base.stableHeight;

    const safeArea: SafeAreaInsets = wa?.safeAreaInset
      ? normalizeInset(wa.safeAreaInset)
      : this.simulated
        ? { top: 0, right: 0, bottom: 20, left: 0 }
        : base.safeArea;

    const contentSafeArea: SafeAreaInsets = wa?.contentSafeAreaInset
      ? normalizeInset(wa.contentSafeAreaInset)
      : this.simulated
        ? { top: 44, right: 0, bottom: 20, left: 0 }
        : safeArea;

    const isFullscreen = Boolean(wa?.isFullscreen) || base.isFullscreen;

    return {
      ...base,
      stableHeight,
      isFullscreen,
      safeArea,
      contentSafeArea,
    };
  }

  protected override applyViewportCssVars(metrics: ViewportMetrics): void {
    super.applyViewportCssVars(metrics);
    if (typeof document === 'undefined') {
      return;
    }
    const root = document.documentElement.style;
    root.setProperty('--tg-viewport-stable-height', `${metrics.stableHeight}px`);
    root.setProperty('--tg-viewport-height', `${metrics.height}px`);
    root.setProperty('--tg-safe-area-inset-top', `${metrics.safeArea.top}px`);
    root.setProperty('--tg-safe-area-inset-right', `${metrics.safeArea.right}px`);
    root.setProperty('--tg-safe-area-inset-bottom', `${metrics.safeArea.bottom}px`);
    root.setProperty('--tg-safe-area-inset-left', `${metrics.safeArea.left}px`);
    root.setProperty('--tg-content-safe-area-inset-top', `${metrics.contentSafeArea.top}px`);
    root.setProperty('--tg-content-safe-area-inset-right', `${metrics.contentSafeArea.right}px`);
    root.setProperty('--tg-content-safe-area-inset-bottom', `${metrics.contentSafeArea.bottom}px`);
    root.setProperty('--tg-content-safe-area-inset-left', `${metrics.contentSafeArea.left}px`);
  }

  override async getIdentity(): Promise<PeerIdentity> {
    return this.identityManager.getIdentity();
  }

  override detectPreferredLocale(): 'en' | 'ru' {
    const tgLang = this.webApp?.initDataUnsafe?.user?.language_code;
    return detectBrowserLocale(tgLang);
  }

  override getInitialInvite(): RoomInvitePayload | null {
    const startParam = this.webApp?.initDataUnsafe?.start_param ?? parseStartParamFromUrl();
    if (startParam) {
      const decoded = decodeStartAppParam(startParam);
      if (decoded) {
        return decoded;
      }
    }
    if (typeof window !== 'undefined') {
      return parseWebLocation({
        pathname: window.location.pathname,
        hash: window.location.hash,
        search: window.location.search,
      });
    }
    return null;
  }

  override async shareInvite(
    invite: RoomInvitePayload,
    text: string,
    options?: ShareLinkOptions
  ): Promise<boolean> {
    const links = buildRoomShareLinks(invite, options);
    const wa = this.webApp;

    if (wa?.openTelegramLink) {
      try {
        const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(
          links.telegramUrl
        )}&text=${encodeURIComponent(text)}`;
        wa.openTelegramLink(shareUrl);
        return true;
      } catch {
        // Fall through to switchInlineQuery or clipboard
      }
    }

    if (wa?.switchInlineQuery) {
      try {
        wa.switchInlineQuery(links.startAppParam, ['users', 'groups', 'channels']);
        return true;
      } catch {
        // Fall through to Web Share / clipboard
      }
    }

    return super.shareInvite(invite, text, options);
  }

  override openExternalLink(url: string): void {
    if (!isSafeExternalUrl(url)) {
      return;
    }
    const wa = this.webApp;
    if (wa) {
      try {
        if (/^https?:\/\/t\.me\//i.test(url) && wa.openTelegramLink) {
          wa.openTelegramLink(url);
          return;
        }
        if (wa.openLink) {
          wa.openLink(url, { try_instant_view: false });
          return;
        }
      } catch {
        // Fall back to window.open
      }
    }
    super.openExternalLink(url);
  }

  override getTelegramTheme(): TelegramThemeSnapshot | null {
    return this.telegramTheme;
  }

  override setChromeColors(headerHex: string, backgroundHex: string): void {
    super.setChromeColors(headerHex, backgroundHex);
    const wa = this.webApp;
    if (!wa) {
      return;
    }
    try {
      wa.setHeaderColor?.(headerHex);
      wa.setBackgroundColor?.(backgroundHex);
    } catch {
      // Older TMA versions only accept preset keywords
    }
  }

  private clearActiveBackButton(): void {
    const backBtn = this.webApp?.BackButton;
    if (backBtn && this.activeBackHandler) {
      try {
        backBtn.offClick(this.activeBackHandler);
      } catch {
        // Ignore
      }
    }
    this.activeBackHandler = null;
  }

  override setBackButton(visible: boolean, onClick?: () => void): () => void {
    const backBtn = this.webApp?.BackButton;
    if (!backBtn) {
      return () => {};
    }

    this.clearActiveBackButton();

    if (!visible) {
      try {
        backBtn.hide();
      } catch {
        // Ignore
      }
      return () => {};
    }

    const handler = () => {
      this.triggerHaptic('light');
      onClick?.();
    };
    this.activeBackHandler = handler;

    try {
      backBtn.onClick(handler);
      backBtn.show();
    } catch {
      // Ignore
    }

    return () => {
      if (this.activeBackHandler === handler) {
        this.clearActiveBackButton();
        try {
          backBtn.hide();
        } catch {
          // Ignore
        }
      }
    };
  }

  override triggerHaptic(style: HapticImpactStyle): void {
    const haptic = this.webApp?.HapticFeedback;
    if (haptic) {
      try {
        if (style === 'selection') {
          haptic.selectionChanged();
        } else {
          haptic.impactOccurred(style);
        }
        return;
      } catch {
        // Fall back to vibration API
      }
    }
    super.triggerHaptic(style);
  }

  override async requestFullscreen(element?: HTMLElement | null): Promise<boolean> {
    const wa = this.webApp;
    if (wa?.requestFullscreen) {
      try {
        wa.requestFullscreen();
        this.updateViewportMetrics();
        return true;
      } catch {
        // Fall back to browser Fullscreen API
      }
    }
    return super.requestFullscreen(element);
  }

  override async exitFullscreen(): Promise<void> {
    const wa = this.webApp;
    if (wa?.exitFullscreen) {
      try {
        wa.exitFullscreen();
        this.updateViewportMetrics();
        return;
      } catch {
        // Fall back to browser Fullscreen API
      }
    }
    return super.exitFullscreen();
  }

  override async lockOrientation(mode: 'landscape' | 'portrait' | 'unlock'): Promise<boolean> {
    const wa = this.webApp;
    if (wa) {
      try {
        if (mode === 'unlock' && wa.unlockOrientation) {
          wa.unlockOrientation();
          return true;
        }
        if (mode !== 'unlock' && wa.lockOrientation) {
          wa.lockOrientation();
          return true;
        }
      } catch {
        // Fall back to Screen Orientation API
      }
    }
    return super.lockOrientation(mode);
  }

  /**
   * Expose raw Telegram initData string for optional micro-signaling HMAC verification.
   */
  getInitDataRaw(): string | undefined {
    const raw = this.webApp?.initData;
    return raw && raw.length > 0 ? raw : undefined;
  }

  /**
   * Allow updating verified Telegram state once micro-signaling confirms HMAC validity.
   */
  async markTelegramVerified(verified: boolean): Promise<PeerIdentity> {
    const tgUser = mapTelegramUser(this.webApp?.initDataUnsafe?.user);
    if (tgUser) {
      return this.identityManager.bindTelegramUser(tgUser, {
        initDataRaw: this.getInitDataRaw(),
        isVerifiedTelegram: verified,
      });
    }
    return this.identityManager.getIdentity();
  }
}
