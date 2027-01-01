/**
 * Rutube MediaProviderPlugin (`rutube.ru/video/<id>`, `rutube.ru/shorts/<id>`, `rutube.ru/play/embed/<id>`).
 * Implements the bidirectional `window.postMessage` JSON protocol, oEmbed metadata lookup,
 * and Native Controls Passthrough.
 */
import { extractStartTimeFromUrl, fetchOEmbedMetadata, safeParseUrl } from '../shared';
import type {
  AspectFitMode,
  MediaProviderInstance,
  MediaProviderPlugin,
  ParsedMediaRef,
  ProviderCapabilities,
  ProviderEvent,
  ProviderMountEnv,
  ProviderPlaybackState,
  ProviderPlaybackStatus,
  ProviderTelemetry,
  QualityLevel,
} from '../types';

const RUTUBE_CAPABILITIES: ProviderCapabilities = {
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

interface RutubeIncomingMessage {
  type?: string;
  data?: {
    time?: number;
    duration?: number;
    state?: string;
    volume?: number;
    code?: string | number;
    message?: string;
  };
}

const RUTUBE_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const RUTUBE_PRIVATE_KEY_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function isAllowedRutubeOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'rutube.ru' || host.endsWith('.rutube.ru');
  } catch {
    return false;
  }
}

function matchRutubeUrl(input: string): ParsedMediaRef | null {
  const url = safeParseUrl(input);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'rutube.ru' && host !== 'm.rutube.ru') return null;

  const segments = url.pathname.split('/').filter(Boolean);
  const startSeconds = extractStartTimeFromUrl(url);
  const privateKey = url.searchParams.get('p') ?? undefined;

  let videoId: string | null = null;
  let isShort = false;

  if (segments[0] === 'video') {
    if (segments[1] === 'private' && segments[2]) {
      videoId = segments[2];
    } else if (segments[1]) {
      videoId = segments[1];
    }
  } else if (segments[0] === 'shorts' && segments[1]) {
    videoId = segments[1];
    isShort = true;
  } else if (segments[0] === 'play' && segments[1] === 'embed' && segments[2]) {
    videoId = segments[2];
  } else if (segments[0] === 'live' && segments[1] === 'video' && segments[2]) {
    videoId = segments[2];
  }

  if (!videoId || !RUTUBE_ID_RE.test(videoId)) {
    return null;
  }

  const canonicalUrl = isShort
    ? `https://rutube.ru/shorts/${videoId}/`
    : `https://rutube.ru/video/${videoId}/`;

  const extra: Record<string, string> = {
    kind: isShort ? 'short' : 'video',
  };
  if (privateKey) {
    extra.privateKey = privateKey;
  }

  return {
    providerId: 'rutube',
    sourceId: videoId,
    canonicalUrl,
    originalInput: input,
    startSeconds,
    isLive: false,
    aspectHint: isShort ? '9:16' : '16:9',
    extra,
  };
}

export const rutubeProvider: MediaProviderPlugin = {
  id: 'rutube',
  name: 'Rutube',
  brandColor: '#00A1E7',
  domains: ['rutube.ru', 'm.rutube.ru'],
  iconSvgPath:
    'M4 4h11.2c3 0 5.3 2 5.3 5 0 2.2-1.2 3.9-3.1 4.6L20.8 20h-4l-3-5.7H8.2V20H4V4zm4.2 3.4v3.9h6.6c1.2 0 2-.8 2-2s-.8-1.9-2-1.9H8.2z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: RUTUBE_CAPABILITIES,
  match: matchRutubeUrl,
  fetchMetadata: fetchOEmbedMetadata,

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv,
  ): Promise<MediaProviderInstance> {
    if (!RUTUBE_ID_RE.test(mediaRef.sourceId)) {
      throw new Error(`Invalid Rutube video ID: "${mediaRef.sourceId}"`);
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

    const embedUrl = new URL(`https://rutube.ru/play/embed/${encodeURIComponent(mediaRef.sourceId)}`);
    embedUrl.searchParams.set('playsinline', '1');
    if (mediaRef.extra?.privateKey && RUTUBE_PRIVATE_KEY_RE.test(mediaRef.extra.privateKey)) {
      embedUrl.searchParams.set('p', mediaRef.extra.privateKey);
    }
    if (mediaRef.startSeconds && mediaRef.startSeconds > 0) {
      embedUrl.searchParams.set('t', String(Math.floor(mediaRef.startSeconds)));
    }

    const iframe = document.createElement('iframe');
    iframe.src = embedUrl.toString();
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.style.pointerEvents = env.nativeControlsPassthrough ? 'auto' : 'none';
    iframe.allowFullscreen = true;
    iframe.setAttribute('playsinline', '1');
    iframe.setAttribute('webkit-playsinline', '1');
    iframe.setAttribute('allow', 'clipboard-write; autoplay; fullscreen; picture-in-picture');
    wrapper.appendChild(iframe);
    container.replaceChildren(wrapper);

    let volume = Math.max(0, Math.min(1, env.initialVolume));
    let duckMultiplier = 1;
    let muted = env.initialMuted;
    let nativeControlsPassthrough = env.nativeControlsPassthrough;
    let aspectMode: AspectFitMode = env.aspectFitMode;
    let destroyed = false;
    let programmaticUntil = 0;

    let state: ProviderPlaybackState = {
      status: 'loading',
      currentTime: mediaRef.startSeconds ?? 0,
      duration: mediaRef.durationSeconds ?? null,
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

    const postCommand = (type: string, data: Record<string, unknown> = {}): void => {
      if (destroyed || !iframe.contentWindow) return;
      try {
        iframe.contentWindow.postMessage(JSON.stringify({ type, data }), 'https://rutube.ru');
      } catch {
        // Ignore if iframe is not ready
      }
    };

    const applyIframeStyle = (): void => {
      iframe.style.pointerEvents = nativeControlsPassthrough ? 'auto' : 'none';
      iframe.style.transform = aspectMode === 'fill' ? 'scale(1.18)' : 'none';
    };

    const applyEffectiveVolume = (): void => {
      if (muted) {
        postCommand('player:mute');
      } else {
        postCommand('player:unMute');
        postCommand('player:setVolume', {
          volume: Math.round(Math.max(0, Math.min(1, volume * duckMultiplier)) * 1000) / 1000,
        });
      }
    };

    const onMessage = (event: MessageEvent): void => {
      if (destroyed) return;
      if (!iframe.contentWindow || event.source !== iframe.contentWindow) return;
      if (!isAllowedRutubeOrigin(event.origin)) return;

      let parsed: RutubeIncomingMessage | null = null;
      if (typeof event.data === 'string') {
        try {
          parsed = JSON.parse(event.data) as RutubeIncomingMessage;
        } catch {
          return;
        }
      } else if (event.data && typeof event.data === 'object') {
        parsed = event.data as RutubeIncomingMessage;
      }

      if (!parsed?.type) return;

      switch (parsed.type) {
        case 'player:ready': {
          applyEffectiveVolume();
          updateState({ status: 'ready' });
          emit({ type: 'ready', duration: state.duration });
          break;
        }
        case 'player:durationChange': {
          const dur = parsed.data?.duration;
          if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
            updateState({ duration: dur });
          }
          break;
        }
        case 'player:currentTime': {
          const t = parsed.data?.time;
          if (typeof t === 'number' && Number.isFinite(t)) {
            if (
              nativeControlsPassthrough &&
              Date.now() > programmaticUntil &&
              Math.abs(t - state.currentTime) > 1.8
            ) {
              emit({ type: 'userInteraction', action: 'seek', timeSeconds: t });
            }
            state = { ...state, currentTime: t };
            emit({ type: 'timeUpdate', currentTime: t, bufferedAheadSeconds: 0 });
          }
          break;
        }
        case 'player:changeState': {
          const rawState = parsed.data?.state;
          let nextStatus: ProviderPlaybackStatus = state.status;
          if (rawState === 'playing') {
            nextStatus = 'playing';
            emit({ type: 'buffering', isBuffering: false });
            if (nativeControlsPassthrough && Date.now() > programmaticUntil) {
              emit({ type: 'userInteraction', action: 'play', timeSeconds: state.currentTime });
            }
          } else if (rawState === 'paused' || rawState === 'stopped') {
            nextStatus = 'paused';
            emit({ type: 'buffering', isBuffering: false });
            if (nativeControlsPassthrough && Date.now() > programmaticUntil) {
              emit({ type: 'userInteraction', action: 'pause', timeSeconds: state.currentTime });
            }
          } else if (rawState === 'buffering') {
            nextStatus = 'buffering';
            emit({ type: 'buffering', isBuffering: true });
          }
          updateState({ status: nextStatus, autoplayBlocked: false });
          break;
        }
        case 'player:playComplete': {
          updateState({ status: 'ended' });
          emit({ type: 'ended' });
          break;
        }
        case 'player:error': {
          const msg = parsed.data?.message || 'Rutube player reported an error.';
          const code = String(parsed.data?.code ?? 'rutube_error');
          updateState({ status: 'error', errorCode: code, errorMessage: msg });
          emit({ type: 'error', code, message: msg, recoverable: true });
          break;
        }
        default:
          break;
      }
    };

    window.addEventListener('message', onMessage);

    const onIframeLoad = (): void => {
      if (!destroyed && state.status === 'loading') {
        applyEffectiveVolume();
        updateState({ status: 'ready' });
        emit({ type: 'ready', duration: state.duration });
      }
    };
    iframe.addEventListener('load', onIframeLoad, { once: true });

    return {
      providerId: 'rutube',
      mediaRef,
      capabilities: RUTUBE_CAPABILITIES,

      async play(): Promise<void> {
        markProgrammatic();
        postCommand('player:play');
      },

      async pause(): Promise<void> {
        markProgrammatic();
        postCommand('player:pause');
      },

      async seek(seconds: number): Promise<void> {
        if (!Number.isFinite(seconds)) return;
        const clamped = Math.max(0, seconds);
        markProgrammatic(900);
        postCommand('player:setCurrentTime', { time: clamped });
        updateState({ currentTime: clamped });
      },

      async setPlaybackRate(_rate: number): Promise<void> {
        // Rutube embed postMessage API does not expose playbackRate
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
        return [{ id: 'auto', label: 'Auto (Rutube)', isAuto: true }];
      },

      async setQuality(_id: string): Promise<void> {
        // Quality is selected inside Rutube's native controls via Native Controls Passthrough
      },

      getTelemetry(): ProviderTelemetry {
        return {
          bufferedAheadSeconds: state.bufferedAheadSeconds,
          sourceLabel: 'Rutube',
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
        window.removeEventListener('message', onMessage);
        iframe.removeEventListener('load', onIframeLoad);
        listeners.clear();
        container.replaceChildren();
      },
    };
  },
};
