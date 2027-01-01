import { buildRoomShareLinks, parseWebLocation } from './deeplink';
import { createIdentityManager, type IdentityManager } from './identity';
import { kadrStorage, type KadrStorage } from './storage';
import type {
  HapticImpactStyle,
  MediaSessionActionHandlers,
  MediaSessionSnapshot,
  NetworkSaveDataInfo,
  PeerIdentity,
  PlatformBridge,
  PlatformKind,
  PlatformLifecycleState,
  RoomInvitePayload,
  RoomShareLinks,
  SafeAreaInsets,
  ShareLinkOptions,
  TelegramThemeSnapshot,
  ViewportMetrics,
} from './types';

interface NetworkInformationLike extends EventTarget {
  readonly saveData?: boolean;
  readonly effectiveType?: string;
  readonly downlink?: number;
  readonly rtt?: number;
}

interface NavigatorWithExtensions extends Navigator {
  readonly connection?: NetworkInformationLike;
  readonly mozConnection?: NetworkInformationLike;
  readonly webkitConnection?: NetworkInformationLike;
}

interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

interface WakeLockSentinelLike extends EventTarget {
  readonly released: boolean;
  release(): Promise<void>;
}

interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  readonly window?: Window | null;
}

export interface PictureInPictureResult {
  readonly active: boolean;
  readonly mode: 'video-pip' | 'document-pip' | 'unsupported';
  readonly pipWindow?: Window;
}

const KEYBOARD_OPEN_THRESHOLD_PX = 120;

const HAPTIC_DURATION_MS: Readonly<Record<HapticImpactStyle, number>> = {
  selection: 5,
  light: 8,
  soft: 10,
  rigid: 12,
  medium: 15,
  heavy: 24,
};

function normalizeEffectiveType(
  raw: string | undefined
): NetworkSaveDataInfo['effectiveType'] {
  if (raw === 'slow-2g' || raw === '2g' || raw === '3g' || raw === '4g') {
    return raw;
  }
  return 'unknown';
}

export function readNetworkSaveDataInfo(): NetworkSaveDataInfo {
  if (typeof navigator === 'undefined') {
    return {
      saveData: false,
      effectiveType: 'unknown',
      isMeteredLikely: false,
    };
  }
  const nav = navigator as NavigatorWithExtensions;
  const conn = nav.connection ?? nav.mozConnection ?? nav.webkitConnection;
  if (!conn) {
    return {
      saveData: false,
      effectiveType: 'unknown',
      isMeteredLikely: false,
    };
  }
  const saveData = Boolean(conn.saveData);
  const effectiveType = normalizeEffectiveType(conn.effectiveType);
  const downlinkMbps =
    typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : undefined;
  const rttMs = typeof conn.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : undefined;
  const isMeteredLikely =
    saveData || effectiveType === 'slow-2g' || effectiveType === '2g' || effectiveType === '3g';

  return {
    saveData,
    effectiveType,
    downlinkMbps,
    rttMs,
    isMeteredLikely,
  };
}

export function detectBrowserLocale(overrideLang?: string): 'en' | 'ru' {
  const candidates: string[] = [];
  if (overrideLang) {
    candidates.push(overrideLang);
  }
  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) {
      candidates.push(...navigator.languages);
    }
    if (navigator.language) {
      candidates.push(navigator.language);
    }
  }
  for (const lang of candidates) {
    const normalized = lang.trim().toLowerCase();
    if (normalized === 'ru' || normalized.startsWith('ru-')) {
      return 'ru';
    }
    if (normalized === 'en' || normalized.startsWith('en-')) {
      return 'en';
    }
  }
  return 'en';
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea fallback
    }
  }
  if (typeof document === 'undefined') {
    return false;
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

/**
 * Picture-in-Picture helper supporting standard HTMLVideoElement PiP and
 * Document Picture-in-Picture when available.
 */
export async function enterPictureInPicture(
  videoElement?: HTMLVideoElement | null,
  options?: { preferDocumentPip?: boolean; width?: number; height?: number }
): Promise<PictureInPictureResult> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { active: false, mode: 'unsupported' };
  }

  const docPip = (window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi })
    .documentPictureInPicture;

  if (options?.preferDocumentPip && docPip?.requestWindow) {
    try {
      const pipWindow = await docPip.requestWindow({
        width: options.width ?? 480,
        height: options.height ?? 270,
      });
      return { active: true, mode: 'document-pip', pipWindow };
    } catch {
      // Fall back to standard video PiP
    }
  }

  if (
    videoElement &&
    'pictureInPictureEnabled' in document &&
    document.pictureInPictureEnabled &&
    typeof videoElement.requestPictureInPicture === 'function'
  ) {
    try {
      if (document.pictureInPictureElement === videoElement) {
        return { active: true, mode: 'video-pip' };
      }
      await videoElement.requestPictureInPicture();
      return { active: true, mode: 'video-pip' };
    } catch {
      return { active: false, mode: 'video-pip' };
    }
  }

  // Safari webkitPresentationMode fallback
  const safariVideo = videoElement as unknown as {
    webkitSupportsPresentationMode?: (mode: string) => boolean;
    webkitSetPresentationMode?: (mode: string) => void;
  };
  if (
    safariVideo?.webkitSupportsPresentationMode?.('picture-in-picture') &&
    typeof safariVideo.webkitSetPresentationMode === 'function'
  ) {
    try {
      safariVideo.webkitSetPresentationMode('picture-in-picture');
      return { active: true, mode: 'video-pip' };
    } catch {
      return { active: false, mode: 'video-pip' };
    }
  }

  return { active: false, mode: 'unsupported' };
}

export async function leavePictureInPicture(): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const docPip = (window as unknown as { documentPictureInPicture?: DocumentPictureInPictureApi })
    .documentPictureInPicture;
  if (docPip?.window) {
    try {
      docPip.window.close();
    } catch {
      // Ignore close error
    }
  }
  if (document.pictureInPictureElement && typeof document.exitPictureInPicture === 'function') {
    try {
      await document.exitPictureInPicture();
    } catch {
      // Ignore exit error
    }
  }
}

export function readCssSafeAreaInsets(): SafeAreaInsets {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  const style = getComputedStyle(document.documentElement);
  const parsePx = (prop: string): number => {
    const raw = style.getPropertyValue(prop).trim();
    const num = parseFloat(raw);
    return Number.isFinite(num) ? Math.max(0, num) : 0;
  };
  return {
    top: parsePx('--app-safe-area-top'),
    right: parsePx('--app-safe-area-right'),
    bottom: parsePx('--app-safe-area-bottom'),
    left: parsePx('--app-safe-area-left'),
  };
}

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export class WebPWABridge implements PlatformBridge {
  readonly kind: PlatformKind = 'web-pwa';

  protected readonly identityManager: IdentityManager;
  protected readonly viewportListeners = new Set<(metrics: ViewportMetrics) => void>();
  protected readonly lifecycleListeners = new Set<(state: PlatformLifecycleState) => void>();
  protected readonly networkListeners = new Set<(info: NetworkSaveDataInfo) => void>();
  protected readonly themeListeners = new Set<(theme: TelegramThemeSnapshot | null) => void>();

  protected initialized = false;
  protected lifecycleState: PlatformLifecycleState = 'active';
  protected viewportMetrics: ViewportMetrics;
  protected networkInfo: NetworkSaveDataInfo;

  private wakeLockDesired = false;
  private wakeLockSentinel: WakeLockSentinelLike | null = null;
  private baselineInnerHeight = 0;
  private cleanupFns: Array<() => void> = [];

  constructor(storage: KadrStorage = kadrStorage) {
    this.identityManager = createIdentityManager(storage);
    this.baselineInnerHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
    this.viewportMetrics = this.computeViewportMetrics();
    this.networkInfo = readNetworkSaveDataInfo();
  }

  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }
    this.initialized = true;

    await this.identityManager.initialize({ platform: this.kind });

    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    this.baselineInnerHeight = window.innerHeight;
    this.updateViewportMetrics();

    const onResize = () => {
      // Track tallest layout height per orientation to avoid shrinking baseline when keyboard opens
      const isLandscape = window.innerWidth > window.innerHeight;
      const wasLandscape = this.viewportMetrics.isLandscape;
      if (isLandscape !== wasLandscape || window.innerHeight > this.baselineInnerHeight) {
        this.baselineInnerHeight = window.innerHeight;
      }
      this.updateViewportMetrics();
    };

    const onVisualViewportChange = () => {
      this.updateViewportMetrics();
    };

    const onFullscreenChange = () => {
      this.updateViewportMetrics();
    };

    const onVisibilityChange = () => {
      const nextState: PlatformLifecycleState =
        document.visibilityState === 'visible' ? 'active' : 'background';
      this.setLifecycleState(nextState);
      if (nextState === 'active' && this.wakeLockDesired) {
        void this.acquireWakeLock();
      }
    };

    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('visibilitychange', onVisibilityChange);

    this.cleanupFns.push(() => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    });

    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onVisualViewportChange, { passive: true });
      window.visualViewport.addEventListener('scroll', onVisualViewportChange, { passive: true });
      this.cleanupFns.push(() => {
        window.visualViewport?.removeEventListener('resize', onVisualViewportChange);
        window.visualViewport?.removeEventListener('scroll', onVisualViewportChange);
      });
    }

    const nav = navigator as NavigatorWithExtensions;
    const conn = nav.connection ?? nav.mozConnection ?? nav.webkitConnection;
    if (conn) {
      const onConnChange = () => {
        this.networkInfo = readNetworkSaveDataInfo();
        for (const cb of this.networkListeners) {
          cb(this.networkInfo);
        }
      };
      conn.addEventListener('change', onConnChange);
      this.cleanupFns.push(() => {
        conn.removeEventListener('change', onConnChange);
      });
    }
  }

  destroy(): void {
    for (const fn of this.cleanupFns) {
      try {
        fn();
      } catch {
        // Ignore teardown errors
      }
    }
    this.cleanupFns = [];
    this.wakeLockDesired = false;
    void this.releaseWakeLock();
    this.viewportListeners.clear();
    this.lifecycleListeners.clear();
    this.networkListeners.clear();
    this.themeListeners.clear();
    this.initialized = false;
  }

  protected setLifecycleState(next: PlatformLifecycleState): void {
    if (this.lifecycleState === next) {
      return;
    }
    this.lifecycleState = next;
    for (const cb of this.lifecycleListeners) {
      cb(next);
    }
  }

  protected computeViewportMetrics(): ViewportMetrics {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return {
        width: 1280,
        height: 720,
        stableHeight: 720,
        visualViewportHeight: 720,
        visualViewportOffsetTop: 0,
        keyboardInsetBottom: 0,
        isKeyboardOpen: false,
        isFullscreen: false,
        isLandscape: true,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
        contentSafeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      };
    }

    const width = window.innerWidth;
    const height = window.innerHeight;
    const vv = window.visualViewport;
    const visualHeight = vv ? Math.round(vv.height) : height;
    const visualOffsetTop = vv ? Math.round(vv.offsetTop) : 0;

    const referenceHeight = Math.max(height, this.baselineInnerHeight || height);
    const rawKeyboardInset = Math.max(0, Math.round(referenceHeight - visualHeight - visualOffsetTop));
    const isKeyboardOpen = rawKeyboardInset >= KEYBOARD_OPEN_THRESHOLD_PX;
    const keyboardInsetBottom = isKeyboardOpen ? rawKeyboardInset : 0;

    const isFullscreen = Boolean(
      document.fullscreenElement ||
        (document as unknown as { webkitFullscreenElement?: Element }).webkitFullscreenElement
    );

    const safeArea = readCssSafeAreaInsets();

    return {
      width,
      height,
      stableHeight: height,
      visualViewportHeight: visualHeight,
      visualViewportOffsetTop: visualOffsetTop,
      keyboardInsetBottom,
      isKeyboardOpen,
      isFullscreen,
      isLandscape: width > height,
      safeArea,
      contentSafeArea: safeArea,
    };
  }

  protected applyViewportCssVars(metrics: ViewportMetrics): void {
    if (typeof document === 'undefined') {
      return;
    }
    const root = document.documentElement.style;
    root.setProperty('--app-visual-height', `${metrics.visualViewportHeight}px`);
    root.setProperty('--app-keyboard-offset', `${metrics.keyboardInsetBottom}px`);
    root.setProperty('--app-viewport-width', `${metrics.width}px`);
    root.setProperty('--app-viewport-height', `${metrics.height}px`);
    root.setProperty('--app-viewport-stable-height', `${metrics.stableHeight}px`);
  }

  protected updateViewportMetrics(): void {
    const next = this.computeViewportMetrics();
    this.viewportMetrics = next;
    this.applyViewportCssVars(next);
    for (const cb of this.viewportListeners) {
      cb(next);
    }
  }

  async getIdentity(): Promise<PeerIdentity> {
    return this.identityManager.getIdentity();
  }

  async updateDisplayName(name: string): Promise<PeerIdentity> {
    return this.identityManager.updateDisplayName(name);
  }

  async signPayload(bytes: Uint8Array): Promise<Uint8Array> {
    return this.identityManager.signPayload(bytes);
  }

  async verifySignature(
    publicKeyHex: string,
    bytes: Uint8Array,
    signature: Uint8Array
  ): Promise<boolean> {
    return this.identityManager.verifySignature(publicKeyHex, bytes, signature);
  }

  detectPreferredLocale(): 'en' | 'ru' {
    return detectBrowserLocale();
  }

  getInitialInvite(): RoomInvitePayload | null {
    if (typeof window === 'undefined') {
      return null;
    }
    return parseWebLocation({
      pathname: window.location.pathname,
      hash: window.location.hash,
      search: window.location.search,
    });
  }

  buildShareLinks(invite: RoomInvitePayload, options?: ShareLinkOptions): RoomShareLinks {
    return buildRoomShareLinks(invite, options);
  }

  async shareInvite(
    invite: RoomInvitePayload,
    text: string,
    options?: ShareLinkOptions
  ): Promise<boolean> {
    const links = this.buildShareLinks(invite, options);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Kadr',
          text,
          url: links.webUrl,
        });
        return true;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return false;
        }
      }
    }
    return this.copyText(links.webUrl);
  }

  async copyText(text: string): Promise<boolean> {
    return copyTextToClipboard(text);
  }

  openExternalLink(url: string): void {
    if (typeof window === 'undefined' || !isSafeExternalUrl(url)) {
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  getViewportMetrics(): ViewportMetrics {
    return this.viewportMetrics;
  }

  onViewportChange(cb: (metrics: ViewportMetrics) => void): () => void {
    this.viewportListeners.add(cb);
    return () => {
      this.viewportListeners.delete(cb);
    };
  }

  getLifecycleState(): PlatformLifecycleState {
    return this.lifecycleState;
  }

  onLifecycleChange(cb: (state: PlatformLifecycleState) => void): () => void {
    this.lifecycleListeners.add(cb);
    return () => {
      this.lifecycleListeners.delete(cb);
    };
  }

  getTelegramTheme(): TelegramThemeSnapshot | null {
    return null;
  }

  onTelegramThemeChange(cb: (theme: TelegramThemeSnapshot | null) => void): () => void {
    this.themeListeners.add(cb);
    return () => {
      this.themeListeners.delete(cb);
    };
  }

  setChromeColors(headerHex: string, backgroundHex: string): void {
    if (typeof document === 'undefined') {
      return;
    }
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', headerHex);
    document.documentElement.style.backgroundColor = backgroundHex;
  }

  setBackButton(_visible: boolean, _onClick?: () => void): () => void {
    return () => {
      // Web PWA relies on browser history & in-app navigation bar
    };
  }

  triggerHaptic(style: HapticImpactStyle): void {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(HAPTIC_DURATION_MS[style] ?? 8);
      } catch {
        // Vibration blocked or unsupported
      }
    }
  }

  async requestFullscreen(element?: HTMLElement | null): Promise<boolean> {
    if (typeof document === 'undefined') {
      return false;
    }
    const target = element ?? document.documentElement;
    try {
      if (typeof target.requestFullscreen === 'function') {
        await target.requestFullscreen();
        this.updateViewportMetrics();
        return true;
      }
      const webkitTarget = target as unknown as {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      if (typeof webkitTarget.webkitRequestFullscreen === 'function') {
        await webkitTarget.webkitRequestFullscreen();
        this.updateViewportMetrics();
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  async exitFullscreen(): Promise<void> {
    if (typeof document === 'undefined') {
      return;
    }
    try {
      if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen();
        this.updateViewportMetrics();
        return;
      }
      const webkitDoc = document as unknown as {
        webkitFullscreenElement?: Element;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      if (webkitDoc.webkitFullscreenElement && typeof webkitDoc.webkitExitFullscreen === 'function') {
        await webkitDoc.webkitExitFullscreen();
        this.updateViewportMetrics();
      }
    } catch {
      // Ignore exit errors
    }
  }

  async lockOrientation(mode: 'landscape' | 'portrait' | 'unlock'): Promise<boolean> {
    if (typeof screen === 'undefined' || !screen.orientation) {
      return false;
    }
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (lockType: string) => Promise<void>;
      unlock?: () => void;
    };
    try {
      if (mode === 'unlock') {
        orientation.unlock?.();
        return true;
      }
      if (typeof orientation.lock === 'function') {
        await orientation.lock(mode === 'landscape' ? 'landscape' : 'portrait');
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  private async acquireWakeLock(): Promise<boolean> {
    if (typeof navigator === 'undefined' || typeof document === 'undefined') {
      return false;
    }
    if (document.visibilityState !== 'visible') {
      return false;
    }
    const wakeLockApi = (navigator as unknown as { wakeLock?: WakeLockLike }).wakeLock;
    if (!wakeLockApi?.request) {
      return false;
    }
    if (this.wakeLockSentinel && !this.wakeLockSentinel.released) {
      return true;
    }
    try {
      const sentinel = await wakeLockApi.request('screen');
      this.wakeLockSentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (this.wakeLockSentinel === sentinel) {
          this.wakeLockSentinel = null;
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  private async releaseWakeLock(): Promise<void> {
    const sentinel = this.wakeLockSentinel;
    this.wakeLockSentinel = null;
    if (sentinel && !sentinel.released) {
      try {
        await sentinel.release();
      } catch {
        // Already released
      }
    }
  }

  async setWakeLock(active: boolean): Promise<boolean> {
    this.wakeLockDesired = active;
    if (active) {
      return this.acquireWakeLock();
    }
    await this.releaseWakeLock();
    return true;
  }

  updateMediaSession(
    snapshot: MediaSessionSnapshot,
    handlers?: MediaSessionActionHandlers
  ): void {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    try {
      if (typeof MediaMetadata !== 'undefined') {
        ms.metadata = new MediaMetadata({
          title: snapshot.title || 'Kadr',
          artist: snapshot.artist ?? 'Kadr Watch Party',
          album: snapshot.album ?? '',
          artwork: snapshot.artworkUrl
            ? [{ src: snapshot.artworkUrl, sizes: '512x512', type: 'image/jpeg' }]
            : [],
        });
      }

      ms.playbackState = snapshot.playbackState;

      if (
        typeof ms.setPositionState === 'function' &&
        typeof snapshot.duration === 'number' &&
        Number.isFinite(snapshot.duration) &&
        snapshot.duration > 0
      ) {
        const position = Math.max(
          0,
          Math.min(snapshot.duration, snapshot.position ?? 0)
        );
        const playbackRate =
          typeof snapshot.playbackRate === 'number' && snapshot.playbackRate > 0
            ? snapshot.playbackRate
            : 1;
        ms.setPositionState({
          duration: snapshot.duration,
          playbackRate,
          position,
        });
      }

      const safeSetHandler = (
        action: MediaSessionAction,
        fn: MediaSessionActionHandler | null
      ) => {
        try {
          ms.setActionHandler(action, fn);
        } catch {
          // Unsupported media session action on this browser
        }
      };

      safeSetHandler('play', handlers?.onPlay ? () => handlers.onPlay?.() : null);
      safeSetHandler('pause', handlers?.onPause ? () => handlers.onPause?.() : null);
      safeSetHandler(
        'seekbackward',
        handlers?.onSeekBackward
          ? (details) => handlers.onSeekBackward?.(details.seekOffset ?? 10)
          : null
      );
      safeSetHandler(
        'seekforward',
        handlers?.onSeekForward
          ? (details) => handlers.onSeekForward?.(details.seekOffset ?? 10)
          : null
      );
      safeSetHandler(
        'seekto',
        handlers?.onSeekTo
          ? (details) => {
              if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
                handlers.onSeekTo?.(details.seekTime);
              }
            }
          : null
      );
      safeSetHandler('nexttrack', handlers?.onNextTrack ? () => handlers.onNextTrack?.() : null);
      safeSetHandler(
        'previoustrack',
        handlers?.onPreviousTrack ? () => handlers.onPreviousTrack?.() : null
      );
    } catch {
      // Ignore MediaSession errors on restricted WebViews
    }
  }

  getNetworkInfo(): NetworkSaveDataInfo {
    return this.networkInfo;
  }

  onNetworkInfoChange(cb: (info: NetworkSaveDataInfo) => void): () => void {
    this.networkListeners.add(cb);
    return () => {
      this.networkListeners.delete(cb);
    };
  }

  supportsDisplayCapture(): boolean {
    if (typeof navigator === 'undefined') {
      return false;
    }
    return Boolean(
      navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === 'function'
    );
  }

  supportsAlwaysOnTop(): boolean {
    return false;
  }

  async requestPictureInPicture(
    videoElement?: HTMLVideoElement | null,
    options?: { preferDocumentPip?: boolean; width?: number; height?: number }
  ): Promise<PictureInPictureResult> {
    return enterPictureInPicture(videoElement, options);
  }

  async exitPictureInPicture(): Promise<void> {
    return leavePictureInPicture();
  }
}
