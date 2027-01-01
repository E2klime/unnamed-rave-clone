import { create } from 'zustand';
import {
  DEFAULT_ACCENT,
  DEFAULT_LOCALE,
  DEFAULT_NOSTR_RELAYS,
  DEFAULT_SIGNALING_URL,
  DEFAULT_TMA_APP,
  DEFAULT_TMA_BOT,
  DEFAULT_WEBTORRENT_TRACKERS,
  SIGNALING_MODE,
  type LocalePreference,
} from '../config';
import { kadrStorage, type KadrStorage } from '../platform/storage';
import type { AspectFitMode, ResolutionCap, SubtitleStylePrefs } from '../providers/types';
import type { DriftStrictness } from '../sync/types';
import type { AccentPresetId, ThemeSurfaceMode } from '../theme/tokens';
import type {
  CustomIceServer,
  MatrixBridgeConfig,
  NetworkUserConfig,
} from '../transport/types';
import type {
  AutoDuckingPrefs,
  VoiceAudioProcessing,
  VoiceInputMode,
} from '../voice/types';

export type FullscreenChatPosition =
  | 'bottom-left'
  | 'bottom-right'
  | 'top-left'
  | 'top-right';

export type ChatDensity = 'comfortable' | 'compact';

export interface DevicePreferences {
  // Appearance & Localization
  readonly locale: LocalePreference;
  readonly themeMode: ThemeSurfaceMode;
  readonly accentPreset: AccentPresetId;
  readonly customAccentHex: string;
  readonly ambientCanvasEnabled: boolean;

  // Local Playback, Audio & Sync
  readonly volume: number;
  readonly muted: boolean;
  /** -1000..+2000 ms in 25 ms steps */
  readonly bluetoothAudioOffsetMs: number;
  readonly driftStrictness: DriftStrictness;
  readonly maxResolutionCap: ResolutionCap;
  readonly autoCellularDataSaver: boolean;
  readonly audioOnlyMode: boolean;
  readonly aspectFitMode: AspectFitMode;
  readonly dialogueNormalizerEnabled: boolean;
  readonly nativeControlsPassthrough: boolean;

  // Subtitles
  readonly subtitleStyle: SubtitleStylePrefs;

  // Voice & Smart Auto-Ducking
  readonly voiceInputMode: VoiceInputMode;
  readonly pttKeybind: string;
  readonly vadThresholdDb: number;
  readonly voiceProcessing: VoiceAudioProcessing;
  readonly autoDucking: AutoDuckingPrefs;

  // Visual Comfort & Chat Layout
  readonly fullscreenChatOverlay: boolean;
  readonly fullscreenChatOpacity: number;
  readonly fullscreenChatPosition: FullscreenChatPosition;
  readonly chatDensity: ChatDensity;
  readonly muteFloatingReactions: boolean;
  readonly dockWidthPx: number;
  readonly zenMode: boolean;

  // BYO Network & Deep-Link Config
  readonly network: NetworkUserConfig;
  readonly tmaBotUsername: string;
  readonly tmaAppShortName: string;
}

export const DEFAULT_SUBTITLE_STYLE: SubtitleStylePrefs = {
  enabled: true,
  fontSizePx: 20,
  bottomOffsetPct: 8,
  backgroundOpacity: 0.72,
  timeOffsetSeconds: 0,
};

export const DEFAULT_VOICE_PROCESSING: VoiceAudioProcessing = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  opusDtxLowBandwidth: false,
};

export const DEFAULT_AUTO_DUCKING: AutoDuckingPrefs = {
  enabled: true,
  duckFloor: 0.35,
  attackMs: 100,
  releaseMs: 450,
};

export const DEFAULT_NETWORK_CONFIG: NetworkUserConfig = {
  signalingMode: SIGNALING_MODE,
  signalingServerUrl: DEFAULT_SIGNALING_URL,
  enableMicroSignaling: true,
  nostrRelays: [...DEFAULT_NOSTR_RELAYS],
  enableNostr: true,
  trackerUrls: [...DEFAULT_WEBTORRENT_TRACKERS],
  enableTrackerFallback: true,
  forceRelayFallback: false,
  customIceServers: [],
  matrix: {
    enabled: false,
    homeserverUrl: 'https://matrix.org',
    roomIdOrAlias: '',
  },
};

export const DEFAULT_DEVICE_PREFERENCES: DevicePreferences = {
  locale: DEFAULT_LOCALE,
  themeMode: 'cinema',
  accentPreset: DEFAULT_ACCENT,
  customAccentHex: '#E13B48',
  ambientCanvasEnabled: true,

  volume: 0.85,
  muted: false,
  bluetoothAudioOffsetMs: 0,
  driftStrictness: 'balanced',
  maxResolutionCap: 'auto',
  autoCellularDataSaver: true,
  audioOnlyMode: false,
  aspectFitMode: 'fit',
  dialogueNormalizerEnabled: false,
  nativeControlsPassthrough: false,

  subtitleStyle: DEFAULT_SUBTITLE_STYLE,

  voiceInputMode: 'vad',
  pttKeybind: 'KeyV',
  vadThresholdDb: -42,
  voiceProcessing: DEFAULT_VOICE_PROCESSING,
  autoDucking: DEFAULT_AUTO_DUCKING,

  fullscreenChatOverlay: true,
  fullscreenChatOpacity: 0.82,
  fullscreenChatPosition: 'bottom-left',
  chatDensity: 'comfortable',
  muteFloatingReactions: false,
  dockWidthPx: 340,
  zenMode: false,

  network: DEFAULT_NETWORK_CONFIG,
  tmaBotUsername: DEFAULT_TMA_BOT,
  tmaAppShortName: DEFAULT_TMA_APP,
};

export interface PreferencesStoreState extends DevicePreferences {
  readonly hydrated: boolean;
  hydrateFromStorage(storage?: KadrStorage): Promise<void>;
  updatePreferences(patch: Partial<DevicePreferences>): void;
  setBluetoothAudioOffsetMs(offsetMs: number): void;
  setDockWidthPx(widthPx: number): void;
  updateSubtitleStyle(patch: Partial<SubtitleStylePrefs>): void;
  updateVoiceProcessing(patch: Partial<VoiceAudioProcessing>): void;
  updateAutoDucking(patch: Partial<AutoDuckingPrefs>): void;
  updateNetworkConfig(patch: Partial<NetworkUserConfig>): void;
  updateMatrixConfig(patch: Partial<MatrixBridgeConfig>): void;
  addCustomIceServer(server: Omit<CustomIceServer, 'id'> & { readonly id?: string }): void;
  removeCustomIceServer(id: string): void;
  resetToDefaults(): void;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

function snapBluetoothOffset(ms: number): number {
  const clamped = clamp(ms, -1000, 2000);
  return Math.round(clamped / 25) * 25;
}

function extractSerializablePreferences(state: PreferencesStoreState): DevicePreferences {
  return {
    locale: state.locale,
    themeMode: state.themeMode,
    accentPreset: state.accentPreset,
    customAccentHex: state.customAccentHex,
    ambientCanvasEnabled: state.ambientCanvasEnabled,
    volume: state.volume,
    muted: state.muted,
    bluetoothAudioOffsetMs: state.bluetoothAudioOffsetMs,
    driftStrictness: state.driftStrictness,
    maxResolutionCap: state.maxResolutionCap,
    autoCellularDataSaver: state.autoCellularDataSaver,
    audioOnlyMode: state.audioOnlyMode,
    aspectFitMode: state.aspectFitMode,
    dialogueNormalizerEnabled: state.dialogueNormalizerEnabled,
    nativeControlsPassthrough: state.nativeControlsPassthrough,
    subtitleStyle: state.subtitleStyle,
    voiceInputMode: state.voiceInputMode,
    pttKeybind: state.pttKeybind,
    vadThresholdDb: state.vadThresholdDb,
    voiceProcessing: state.voiceProcessing,
    autoDucking: state.autoDucking,
    fullscreenChatOverlay: state.fullscreenChatOverlay,
    fullscreenChatOpacity: state.fullscreenChatOpacity,
    fullscreenChatPosition: state.fullscreenChatPosition,
    chatDensity: state.chatDensity,
    muteFloatingReactions: state.muteFloatingReactions,
    dockWidthPx: state.dockWidthPx,
    zenMode: state.zenMode,
    network: state.network,
    tmaBotUsername: state.tmaBotUsername,
    tmaAppShortName: state.tmaAppShortName,
  };
}

function mergeHydratedPreferences(
  stored: Partial<DevicePreferences> | null
): DevicePreferences {
  if (!stored) {
    return DEFAULT_DEVICE_PREFERENCES;
  }
  return {
    ...DEFAULT_DEVICE_PREFERENCES,
    ...stored,
    volume: clamp(stored.volume ?? DEFAULT_DEVICE_PREFERENCES.volume, 0, 1),
    bluetoothAudioOffsetMs: snapBluetoothOffset(
      stored.bluetoothAudioOffsetMs ?? DEFAULT_DEVICE_PREFERENCES.bluetoothAudioOffsetMs
    ),
    vadThresholdDb: clamp(
      stored.vadThresholdDb ?? DEFAULT_DEVICE_PREFERENCES.vadThresholdDb,
      -70,
      -10
    ),
    fullscreenChatOpacity: clamp(
      stored.fullscreenChatOpacity ?? DEFAULT_DEVICE_PREFERENCES.fullscreenChatOpacity,
      0.2,
      1
    ),
    dockWidthPx: clamp(
      stored.dockWidthPx ?? DEFAULT_DEVICE_PREFERENCES.dockWidthPx,
      280,
      480
    ),
    subtitleStyle: {
      ...DEFAULT_SUBTITLE_STYLE,
      ...(stored.subtitleStyle ?? {}),
    },
    voiceProcessing: {
      ...DEFAULT_VOICE_PROCESSING,
      ...(stored.voiceProcessing ?? {}),
    },
    autoDucking: {
      ...DEFAULT_AUTO_DUCKING,
      ...(stored.autoDucking ?? {}),
    },
    network: {
      ...DEFAULT_NETWORK_CONFIG,
      ...(stored.network ?? {}),
      nostrRelays: Array.isArray(stored.network?.nostrRelays)
        ? [...stored.network.nostrRelays]
        : [...DEFAULT_NETWORK_CONFIG.nostrRelays],
      trackerUrls: Array.isArray(stored.network?.trackerUrls)
        ? [...stored.network.trackerUrls]
        : [...DEFAULT_NETWORK_CONFIG.trackerUrls],
      customIceServers: Array.isArray(stored.network?.customIceServers)
        ? [...stored.network.customIceServers]
        : [],
      matrix: {
        ...DEFAULT_NETWORK_CONFIG.matrix,
        ...(stored.network?.matrix ?? {}),
      },
    },
  };
}

let activeStorage: KadrStorage = kadrStorage;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist(state: PreferencesStoreState): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
  }
  const snapshot = extractSerializablePreferences(state);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void activeStorage.saveDevicePreferences(snapshot as unknown as Record<string, unknown>);
  }, 120);
}

function generateIceId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `ice_${Date.now().toString(36)}_${Math.floor(performance.now()).toString(36)}`;
}

export const usePreferencesStore = create<PreferencesStoreState>((set, get) => ({
  ...DEFAULT_DEVICE_PREFERENCES,
  hydrated: false,

  async hydrateFromStorage(storage: KadrStorage = kadrStorage): Promise<void> {
    activeStorage = storage;
    const stored = await storage.getDevicePreferences<Partial<DevicePreferences>>();
    const merged = mergeHydratedPreferences(stored);
    set({
      ...merged,
      hydrated: true,
    });
  },

  updatePreferences(patch: Partial<DevicePreferences>): void {
    set((prev) => {
      const next: PreferencesStoreState = {
        ...prev,
        ...patch,
        volume:
          patch.volume !== undefined ? clamp(patch.volume, 0, 1) : prev.volume,
        bluetoothAudioOffsetMs:
          patch.bluetoothAudioOffsetMs !== undefined
            ? snapBluetoothOffset(patch.bluetoothAudioOffsetMs)
            : prev.bluetoothAudioOffsetMs,
        vadThresholdDb:
          patch.vadThresholdDb !== undefined
            ? clamp(patch.vadThresholdDb, -70, -10)
            : prev.vadThresholdDb,
        fullscreenChatOpacity:
          patch.fullscreenChatOpacity !== undefined
            ? clamp(patch.fullscreenChatOpacity, 0.2, 1)
            : prev.fullscreenChatOpacity,
        dockWidthPx:
          patch.dockWidthPx !== undefined
            ? clamp(patch.dockWidthPx, 280, 480)
            : prev.dockWidthPx,
      };
      schedulePersist(next);
      return next;
    });
  },

  setBluetoothAudioOffsetMs(offsetMs: number): void {
    get().updatePreferences({ bluetoothAudioOffsetMs: snapBluetoothOffset(offsetMs) });
  },

  setDockWidthPx(widthPx: number): void {
    get().updatePreferences({ dockWidthPx: clamp(Math.round(widthPx), 280, 480) });
  },

  updateSubtitleStyle(patch: Partial<SubtitleStylePrefs>): void {
    set((prev) => {
      const subtitleStyle: SubtitleStylePrefs = {
        ...prev.subtitleStyle,
        ...patch,
        fontSizePx: clamp(patch.fontSizePx ?? prev.subtitleStyle.fontSizePx, 12, 42),
        bottomOffsetPct: clamp(
          patch.bottomOffsetPct ?? prev.subtitleStyle.bottomOffsetPct,
          2,
          40
        ),
        backgroundOpacity: clamp(
          patch.backgroundOpacity ?? prev.subtitleStyle.backgroundOpacity,
          0,
          1
        ),
      };
      const next = { ...prev, subtitleStyle };
      schedulePersist(next);
      return { subtitleStyle };
    });
  },

  updateVoiceProcessing(patch: Partial<VoiceAudioProcessing>): void {
    set((prev) => {
      const voiceProcessing: VoiceAudioProcessing = {
        ...prev.voiceProcessing,
        ...patch,
      };
      const next = { ...prev, voiceProcessing };
      schedulePersist(next);
      return { voiceProcessing };
    });
  },

  updateAutoDucking(patch: Partial<AutoDuckingPrefs>): void {
    set((prev) => {
      const autoDucking: AutoDuckingPrefs = {
        ...prev.autoDucking,
        ...patch,
        duckFloor: clamp(patch.duckFloor ?? prev.autoDucking.duckFloor, 0.05, 1),
        attackMs: clamp(patch.attackMs ?? prev.autoDucking.attackMs, 20, 1000),
        releaseMs: clamp(patch.releaseMs ?? prev.autoDucking.releaseMs, 50, 3000),
      };
      const next = { ...prev, autoDucking };
      schedulePersist(next);
      return { autoDucking };
    });
  },

  updateNetworkConfig(patch: Partial<NetworkUserConfig>): void {
    set((prev) => {
      const network: NetworkUserConfig = {
        ...prev.network,
        ...patch,
        matrix: patch.matrix ? { ...prev.network.matrix, ...patch.matrix } : prev.network.matrix,
      };
      const next = { ...prev, network };
      schedulePersist(next);
      return { network };
    });
  },

  updateMatrixConfig(patch: Partial<MatrixBridgeConfig>): void {
    set((prev) => {
      const network: NetworkUserConfig = {
        ...prev.network,
        matrix: {
          ...prev.network.matrix,
          ...patch,
        },
      };
      const next = { ...prev, network };
      schedulePersist(next);
      return { network };
    });
  },

  addCustomIceServer(server: Omit<CustomIceServer, 'id'> & { readonly id?: string }): void {
    set((prev) => {
      const entry: CustomIceServer = {
        id: server.id ?? generateIceId(),
        urls: server.urls,
        username: server.username,
        credential: server.credential,
      };
      const network: NetworkUserConfig = {
        ...prev.network,
        customIceServers: [...prev.network.customIceServers, entry],
      };
      const next = { ...prev, network };
      schedulePersist(next);
      return { network };
    });
  },

  removeCustomIceServer(id: string): void {
    set((prev) => {
      const network: NetworkUserConfig = {
        ...prev.network,
        customIceServers: prev.network.customIceServers.filter((item) => item.id !== id),
      };
      const next = { ...prev, network };
      schedulePersist(next);
      return { network };
    });
  },

  resetToDefaults(): void {
    set((prev) => {
      const next: PreferencesStoreState = {
        ...prev,
        ...DEFAULT_DEVICE_PREFERENCES,
      };
      schedulePersist(next);
      return { ...DEFAULT_DEVICE_PREFERENCES };
    });
  },
}));

/**
 * Resolve effective UI locale (`en` | `ru`) combining user preference and platform detection.
 */
export function resolveEffectiveLocale(
  preference: LocalePreference,
  detected: 'en' | 'ru'
): 'en' | 'ru' {
  return preference === 'auto' ? detected : preference;
}
