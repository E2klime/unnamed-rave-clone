/**
 * VK Video MediaProviderPlugin (`vkvideo.ru`, `vk.com/video...`, `vk.com/clip...`, `video_ext.php`).
 * Parses negative community `oid`s and unlisted `hash` tokens, embeds `video_ext.php?js_api=1`,
 * drives playback via `VK.VideoPlayer`, and supports Native Controls Passthrough.
 */
import { extractStartTimeFromUrl, loadExternalScript, safeParseUrl } from '../shared';
import type {
  AspectFitMode,
  MediaProviderInstance,
  MediaProviderPlugin,
  ParsedMediaRef,
  ProviderCapabilities,
  ProviderEvent,
  ProviderMountEnv,
  ProviderPlaybackState,
  ProviderTelemetry,
  QualityLevel,
} from '../types';

const VK_VIDEO_API_SRC = 'https://vk.com/js/api/videoplayer.js';

interface VKVideoPlayerEvent {
  time?: number;
  duration?: number;
  volume?: number;
  state?: string;
  error?: string;
}

interface VKVideoPlayerApi {
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setVolume(volume: number): void;
  getVolume(): number;
  mute(): void;
  unmute(): void;
  isMuted(): boolean;
  getCurrentTime(): number;
  getDuration(): number;
  getState(): string;
  on(event: string, cb: (data?: VKVideoPlayerEvent) => void): void;
  off?(event: string, cb: (data?: VKVideoPlayerEvent) => void): void;
  destroy?(): void;
}

interface VKNamespace {
  VideoPlayer?: (iframe: HTMLIFrameElement) => VKVideoPlayerApi;
}

declare global {
  interface Window {
    VK?: VKNamespace;
  }
}

const VK_CAPABILITIES: ProviderCapabilities = {
  isLive: false,
  canSeek: true,
  canSetPlaybackRate: false,
  canSelectQualityProgrammatically: false,
  requiresNativeControlsForQuality: true,
  supportsAudioDuckingGainNode: false,
  supportsAmbientCanvas: false,
  supportsSubtitles: false,
  supportsStreamChat: false,
  supportsPictureInPicture: false,
  supportsAudioOnlyMode: false,
};

function isVkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return (
    host === 'vk.com' ||
    host === 'm.vk.com' ||
    host === 'vkvideo.ru' ||
    host === 'm.vkvideo.ru' ||
    host === 'vk.ru'
  );
}

interface ParsedVkVideo {
  oid: string;
  id: string;
  hash?: string;
  isClip: boolean;
}

function parseVkTarget(url: URL): ParsedVkVideo | null {
  // Format 1: video_ext.php?oid=-12345&id=67890&hash=abcdef
  if (url.pathname.toLowerCase().includes('video_ext.php')) {
    const oid = url.searchParams.get('oid');
    const id = url.searchParams.get('id');
    const hash = url.searchParams.get('hash') ?? undefined;
    if (oid && id && /^-?\d+$/.test(oid) && /^\d+$/.test(id)) {
      return { oid, id, hash, isClip: false };
    }
    return null;
  }

  // Format 2: ?z=video-12345_67890/hash or ?z=clip-12345_67890
  const zParam = url.searchParams.get('z');
  if (zParam) {
    const zMatch = /(video|clip)(-?\d+)_(\d+)(?:[/_]([a-zA-Z0-9]+))?/i.exec(zParam);
    if (zMatch) {
      return {
        isClip: zMatch[1].toLowerCase() === 'clip',
        oid: zMatch[2],
        id: zMatch[3],
        hash: zMatch[4] ?? url.searchParams.get('hash') ?? undefined,
      };
    }
  }

  // Format 3: /video-12345_67890, /clip-12345_67890, /video-12345_67890_hash, /playlist/.../video-12345_67890
  const pathMatch = /(video|clip)(-?\d+)_(\d+)(?:_([a-zA-Z0-9]+))?/i.exec(url.pathname);
  if (pathMatch) {
    return {
      isClip: pathMatch[1].toLowerCase() === 'clip',
      oid: pathMatch[2],
      id: pathMatch[3],
      hash: pathMatch[4] ?? url.searchParams.get('hash') ?? undefined,
    };
  }

  return null;
}

const VK_OID_RE = /^-?\d+$/;
const VK_ID_RE = /^\d+$/;
const VK_HASH_RE = /^[a-zA-Z0-9]+$/;

function matchVkVideoUrl(input: string): ParsedMediaRef | null {
  const url = safeParseUrl(input);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || !isVkHost(url.hostname)) {
    return null;
  }

  const parsed = parseVkTarget(url);
  if (!parsed) return null;

  const startSeconds = extractStartTimeFromUrl(url);
  const sourceId = `${parsed.oid}_${parsed.id}`;
  const kindPrefix = parsed.isClip ? 'clip' : 'video';
  const canonicalUrl = `https://vkvideo.ru/${kindPrefix}${sourceId}`;

  const extra: Record<string, string> = {
    oid: parsed.oid,
    id: parsed.id,
    kind: kindPrefix,
  };
  if (parsed.hash) {
    extra.hash = parsed.hash;
  }

  return {
    providerId: 'vkvideo',
    sourceId,
    canonicalUrl,
    originalInput: input,
    startSeconds,
    isLive: false,
    aspectHint: parsed.isClip ? '9:16' : '16:9',
    extra,
  };
}

export const vkvideoProvider: MediaProviderPlugin = {
  id: 'vkvideo',
  name: 'VK Video',
  brandColor: '#0077FF',
  domains: ['vkvideo.ru', 'vk.com', 'm.vk.com', 'vk.ru'],
  iconSvgPath:
    'M3.4 4.5h17.2c1.1 0 1.9.8 1.9 1.9v11.2c0 1.1-.8 1.9-1.9 1.9H3.4c-1.1 0-1.9-.8-1.9-1.9V6.4c0-1.1.8-1.9 1.9-1.9zm6.2 4.1v6.8l6-3.4-6-3.4z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: VK_CAPABILITIES,
  match: matchVkVideoUrl,

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv,
  ): Promise<MediaProviderInstance> {
    const oid = mediaRef.extra?.oid ?? mediaRef.sourceId.split('_')[0] ?? '';
    const id = mediaRef.extra?.id ?? mediaRef.sourceId.split('_')[1] ?? '';
    const rawHash = mediaRef.extra?.hash;
    const hash = rawHash && VK_HASH_RE.test(rawHash) ? rawHash : undefined;

    if (!VK_OID_RE.test(oid) || !VK_ID_RE.test(id)) {
      throw new Error(`Invalid VK Video identifier: "${mediaRef.sourceId}"`);
    }

    const listeners = new Set<(event: ProviderEvent) => void>();
    const emit = (event: ProviderEvent): void => {
      for (const listener of listeners) {
        listener(event);
      }
    };

    const wrapper = document.createElement('div');
    wrapper.style.position = 'relative';
    wrapper.style.width = '100%';
    wrapper.style.height = '100%';
    wrapper.style.overflow = 'hidden';
    wrapper.style.backgroundColor = '#000000';

    const embedParams = new URLSearchParams({
      oid,
      id,
      hd: '2',
      js_api: '1',
      playsinline: '1',
    });
    if (hash) {
      embedParams.set('hash', hash);
    }

    const iframe = document.createElement('iframe');
    iframe.src = `https://vk.com/video_ext.php?${embedParams.toString()}`;
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.pointerEvents = env.nativeControlsPassthrough ? 'auto' : 'none';
    iframe.allowFullscreen = true;
    iframe.setAttribute('playsinline', '1');
    iframe.setAttribute('webkit-playsinline', '1');
    iframe.setAttribute(
      'allow',
      'autoplay; encrypted-media; fullscreen; picture-in-picture; screen-wake-lock',
    );
    wrapper.appendChild(iframe);
    container.replaceChildren(wrapper);

    let volume = Math.max(0, Math.min(1, env.initialVolume));
    let duckMultiplier = 1;
    let muted = env.initialMuted;
    let nativeControlsPassthrough = env.nativeControlsPassthrough;
    let aspectMode: AspectFitMode = env.aspectFitMode;
    let destroyed = false;
    let vkPlayer: VKVideoPlayerApi | null = null;
    let programmaticUntil = 0;

    let state: ProviderPlaybackState = {
      status: 'loading',
      currentTime: mediaRef.startSeconds ?? 0,
      duration: null,
      playbackRate: 1,
      volume,
      muted,
      bufferedAheadSeconds: 0,
      isLive: false,
      activeQualityId: 'auto',
      autoplayBlocked: false,
    };

    const updateState = (patch: Partial<ProviderPlaybackState>): void => {
      state = { ...state, ...patch };
      emit({ type: 'stateChange', state });
    };

    const markProgrammatic = (ms = 700): void => {
      programmaticUntil = Date.now() + ms;
    };

    const applyIframeStyle = (): void => {
      iframe.style.pointerEvents = nativeControlsPassthrough ? 'auto' : 'none';
      iframe.style.transform = aspectMode === 'fill' ? 'scale(1.18)' : 'none';
    };

    const applyEffectiveVolume = (): void => {
      if (!vkPlayer) return;
      try {
        if (muted) {
          vkPlayer.mute();
        } else {
          vkPlayer.unmute();
          vkPlayer.setVolume(Math.max(0, Math.min(1, volume * duckMultiplier)));
        }
      } catch {
        // Ignore before player init
      }
    };

    try {
      await loadExternalScript(VK_VIDEO_API_SRC, { id: 'kadr-vk-videoplayer-sdk' });
      if (!destroyed && window.VK?.VideoPlayer) {
        vkPlayer = window.VK.VideoPlayer(iframe);

        vkPlayer.on('inited', (data) => {
          if (destroyed) return;
          applyEffectiveVolume();
          const duration =
            typeof data?.duration === 'number' && data.duration > 0
              ? data.duration
              : vkPlayer?.getDuration() || null;
          if (mediaRef.startSeconds && mediaRef.startSeconds > 0) {
            markProgrammatic();
            vkPlayer?.seek(mediaRef.startSeconds);
          }
          updateState({ status: 'ready', duration });
          emit({ type: 'ready', duration });
        });

        vkPlayer.on('started', (data) => {
          if (destroyed) return;
          const t = typeof data?.time === 'number' ? data.time : state.currentTime;
          const duration =
            typeof data?.duration === 'number' && data.duration > 0
              ? data.duration
              : state.duration;
          emit({ type: 'buffering', isBuffering: false });
          updateState({ status: 'playing', currentTime: t, duration, autoplayBlocked: false });
          if (nativeControlsPassthrough && Date.now() > programmaticUntil) {
            emit({ type: 'userInteraction', action: 'play', timeSeconds: t });
          }
        });

        vkPlayer.on('resumed', (data) => {
          if (destroyed) return;
          const t = typeof data?.time === 'number' ? data.time : state.currentTime;
          emit({ type: 'buffering', isBuffering: false });
          updateState({ status: 'playing', currentTime: t, autoplayBlocked: false });
          if (nativeControlsPassthrough && Date.now() > programmaticUntil) {
            emit({ type: 'userInteraction', action: 'play', timeSeconds: t });
          }
        });

        vkPlayer.on('paused', (data) => {
          if (destroyed) return;
          const t = typeof data?.time === 'number' ? data.time : state.currentTime;
          emit({ type: 'buffering', isBuffering: false });
          updateState({ status: 'paused', currentTime: t });
          if (nativeControlsPassthrough && Date.now() > programmaticUntil) {
            emit({ type: 'userInteraction', action: 'pause', timeSeconds: t });
          }
        });

        vkPlayer.on('ended', () => {
          if (destroyed) return;
          updateState({ status: 'ended' });
          emit({ type: 'ended' });
        });

        vkPlayer.on('timeupdate', (data) => {
          if (destroyed) return;
          const t =
            typeof data?.time === 'number'
              ? data.time
              : vkPlayer?.getCurrentTime() ?? state.currentTime;
          const duration =
            typeof data?.duration === 'number' && data.duration > 0
              ? data.duration
              : state.duration;

          if (
            nativeControlsPassthrough &&
            Date.now() > programmaticUntil &&
            Math.abs(t - state.currentTime) > 1.8
          ) {
            emit({ type: 'userInteraction', action: 'seek', timeSeconds: t });
          }

          state = { ...state, currentTime: t, duration };
          emit({ type: 'timeUpdate', currentTime: t, bufferedAheadSeconds: 0 });
        });

        vkPlayer.on('error', (data) => {
          if (destroyed) return;
          const msg = data?.error || 'VK Video player reported a playback error.';
          updateState({ status: 'error', errorCode: 'vk_error', errorMessage: msg });
          emit({ type: 'error', code: 'vk_error', message: msg, recoverable: true });
        });
      }
    } catch (err) {
      if (!destroyed) {
        const msg = err instanceof Error ? err.message : 'Failed to load VK VideoPlayer SDK.';
        emit({ type: 'error', code: 'vk_sdk_load', message: msg, recoverable: true });
      }
    }

    // Fallback ready emission if iframe loads without triggering VK inited
    const onIframeLoad = (): void => {
      if (!destroyed && state.status === 'loading') {
        updateState({ status: 'ready' });
        emit({ type: 'ready', duration: state.duration });
      }
    };
    iframe.addEventListener('load', onIframeLoad, { once: true });

    return {
      providerId: 'vkvideo',
      mediaRef,
      capabilities: VK_CAPABILITIES,

      async play(): Promise<void> {
        markProgrammatic();
        vkPlayer?.play();
      },

      async pause(): Promise<void> {
        markProgrammatic();
        vkPlayer?.pause();
      },

      async seek(seconds: number): Promise<void> {
        if (!Number.isFinite(seconds)) return;
        const clamped = Math.max(0, seconds);
        markProgrammatic(900);
        vkPlayer?.seek(clamped);
        updateState({ currentTime: clamped });
      },

      async setPlaybackRate(_rate: number): Promise<void> {
        // VK.VideoPlayer JS API does not expose playback rate control
      },

      setVolume(nextVolume: number): void {
        volume = Math.max(0, Math.min(1, nextVolume));
        applyEffectiveVolume();
        updateState({ volume });
      },

      setMuted(nextMuted: boolean): void {
        muted = nextMuted;
        applyEffectiveVolume();
        updateState({ muted });
      },

      setDuckingMultiplier(multiplier: number): void {
        duckMultiplier = Math.max(0, Math.min(1, multiplier));
        applyEffectiveVolume();
      },

      setNativeControlsPassthrough(enabled: boolean): void {
        nativeControlsPassthrough = enabled;
        applyIframeStyle();
      },

      setAspectFitMode(mode: AspectFitMode): void {
        aspectMode = mode;
        applyIframeStyle();
      },

      getQualityLevels(): readonly QualityLevel[] {
        return [{ id: 'auto', label: 'Auto (VK Video)', isAuto: true }];
      },

      async setQuality(_id: string): Promise<void> {
        // Quality is selected inside VK's native player via Native Controls Passthrough
      },

      getTelemetry(): ProviderTelemetry {
        return {
          bufferedAheadSeconds: state.bufferedAheadSeconds,
          sourceLabel: 'VK Video',
        };
      },

      getState(): ProviderPlaybackState {
        return state;
      },

      onEvent(cb: (event: ProviderEvent) => void): () => void {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      },

      destroy(): void {
        if (destroyed) return;
        destroyed = true;
        iframe.removeEventListener('load', onIframeLoad);
        try {
          vkPlayer?.destroy?.();
        } catch {
          // Ignore teardown error
        }
        vkPlayer = null;
        listeners.clear();
        container.replaceChildren();
      },
    };
  },
};
