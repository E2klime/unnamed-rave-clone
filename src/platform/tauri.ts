import type { KadrStorage } from './storage';
import type { PlatformKind } from './types';
import { isSafeExternalUrl, WebPWABridge } from './web-pwa';

interface TauriInternalsLike {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  transformCallback?: (callback: (payload: unknown) => void, once?: boolean) => number;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternalsLike;
    __TAURI__?: {
      core?: {
        invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
      };
    };
  }
}

export interface ScreenAudioCaptureHints {
  readonly supportsSystemAudioLoopback: boolean;
  readonly preferredAudioConstraints: MediaTrackConstraints | boolean;
  readonly displayMediaOptions: Record<string, unknown>;
  readonly note: string;
}

export function isTauriEnvironment(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
}

function getTauriInvoke():
  | (<T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>)
  | null {
  if (typeof window === 'undefined') {
    return null;
  }
  if (window.__TAURI_INTERNALS__?.invoke) {
    return (cmd, args) => window.__TAURI_INTERNALS__!.invoke(cmd, args);
  }
  if (window.__TAURI__?.core?.invoke) {
    return (cmd, args) => window.__TAURI__!.core!.invoke(cmd, args);
  }
  return null;
}

export class DesktopTauriBridge extends WebPWABridge {
  override readonly kind: PlatformKind = 'tauri';

  private alwaysOnTopEnabled = false;
  private activeGlobalPttShortcut: string | null = null;
  private pttDisposers: Array<() => void> = [];

  constructor(storage?: KadrStorage) {
    super(storage);
  }

  override async init(): Promise<void> {
    if (this.initialized) {
      return;
    }
    await super.init();
    await this.identityManager.initialize({ platform: 'tauri' });
  }

  override destroy(): void {
    void this.unregisterGlobalPttShortcut();
    super.destroy();
  }

  override supportsAlwaysOnTop(): boolean {
    return isTauriEnvironment();
  }

  async setAlwaysOnTop(enabled: boolean): Promise<boolean> {
    const invoke = getTauriInvoke();
    if (!invoke) {
      return false;
    }
    try {
      await invoke('plugin:window|set_always_on_top', {
        label: 'main',
        value: enabled,
      });
      this.alwaysOnTopEnabled = enabled;
      return true;
    } catch {
      // Fallback for custom Tauri v2 command alias
      try {
        await invoke('set_always_on_top', { enabled });
        this.alwaysOnTopEnabled = enabled;
        return true;
      } catch {
        return false;
      }
    }
  }

  isAlwaysOnTop(): boolean {
    return this.alwaysOnTopEnabled;
  }

  /**
   * Register a global OS-level Push-to-Talk hotkey via Tauri v2 global-shortcut plugin.
   * Returns a disposer that cleanly unregisters the shortcut.
   */
  async registerGlobalPttShortcut(
    accelerator: string,
    onStateChange: (pressed: boolean) => void
  ): Promise<() => Promise<void>> {
    await this.unregisterGlobalPttShortcut();

    const invoke = getTauriInvoke();
    if (!invoke || !accelerator.trim()) {
      return async () => {};
    }

    const normalized = accelerator.trim();
    const internals = window.__TAURI_INTERNALS__;

    try {
      const handlerId = internals?.transformCallback?.((rawEvent: unknown) => {
        const evt = rawEvent as { state?: string } | undefined;
        if (evt?.state === 'Pressed') {
          onStateChange(true);
        } else if (evt?.state === 'Released') {
          onStateChange(false);
        }
      });

      await invoke('plugin:global-shortcut|register', {
        shortcuts: [normalized],
        handler: handlerId,
      });

      this.activeGlobalPttShortcut = normalized;

      const dispose = async () => {
        if (this.activeGlobalPttShortcut === normalized) {
          await this.unregisterGlobalPttShortcut();
        }
      };
      this.pttDisposers.push(() => {
        void dispose();
      });
      return dispose;
    } catch {
      // Global shortcut plugin not registered in host Tauri binary; desktop window keybinds remain active
      return async () => {};
    }
  }

  async unregisterGlobalPttShortcut(): Promise<void> {
    const shortcut = this.activeGlobalPttShortcut;
    this.activeGlobalPttShortcut = null;
    this.pttDisposers = [];

    if (!shortcut) {
      return;
    }
    const invoke = getTauriInvoke();
    if (!invoke) {
      return;
    }
    try {
      await invoke('plugin:global-shortcut|unregister', {
        shortcuts: [shortcut],
      });
    } catch {
      // Already unregistered or plugin unavailable
    }
  }

  /**
   * Provide platform-aware constraints & capabilities for desktop system-audio capture
   * (Windows WASAPI loopback, macOS ScreenCaptureKit, Linux PipeWire).
   */
  getScreenAudioCaptureHints(): ScreenAudioCaptureHints {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const isWindows = /Windows/i.test(ua);
    const isMac = /Macintosh|Mac OS X/i.test(ua);

    if (isWindows) {
      return {
        supportsSystemAudioLoopback: true,
        preferredAudioConstraints: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        displayMediaOptions: {
          systemAudio: 'include',
          surfaceSwitching: 'include',
          selfBrowserSurface: 'exclude',
        },
        note: 'Windows WASAPI desktop audio loopback supported',
      };
    }

    if (isMac) {
      return {
        supportsSystemAudioLoopback: true,
        preferredAudioConstraints: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        displayMediaOptions: {
          systemAudio: 'include',
          surfaceSwitching: 'include',
        },
        note: 'macOS ScreenCaptureKit audio capture supported (requires Screen Recording permission)',
      };
    }

    return {
      supportsSystemAudioLoopback: true,
      preferredAudioConstraints: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      displayMediaOptions: {
        systemAudio: 'include',
      },
      note: 'Desktop PipeWire / WebView audio capture',
    };
  }

  override openExternalLink(url: string): void {
    if (!isSafeExternalUrl(url)) {
      return;
    }
    const invoke = getTauriInvoke();
    if (invoke) {
      void invoke('plugin:opener|open_url', { url }).catch(() => {
        super.openExternalLink(url);
      });
      return;
    }
    super.openExternalLink(url);
  }
}
