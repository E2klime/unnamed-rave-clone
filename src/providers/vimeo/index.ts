import { safeParseUrl } from '../shared';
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

const VIMEO_CAPABILITIES: ProviderCapabilities = {
  isLive: false,
  canSeek: true,
  canSetPlaybackRate: true,
  canSelectQualityProgrammatically: false,
  requiresNativeControlsForQuality: true,
  supportsAudioDuckingGainNode: false,
  supportsAmbientCanvas: false,
  supportsSubtitles: false,
  supportsStreamChat: false,
  supportsPictureInPicture: false,
  supportsAudioOnlyMode: false,
};

const VIMEO_PLAYER_PATH_RE = /^\/video\/(\d+)(?:\/([a-zA-Z0-9]+))?\/?$/i;
const VIMEO_WEB_PATH_RE =
  /^\/(?:(?:channels\/[^/]+|groups\/[^/]+\/videos|manage\/videos|video|ondemand\/[^/]+)\/)?(\d+)(?:\/([a-zA-Z0-9]+))?\/?$/i;
const VIMEO_ID_RE = /^\d+$/;
const VIMEO_HASH_RE = /^[a-zA-Z0-9]+$/;

function parseVimeoTimeHash(input: string): number | undefined {
  const m = input.match(/#t=(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/i);
  if (!m) return undefined;
  const total = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return total > 0 ? total : undefined;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isAllowedVimeoOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'player.vimeo.com' || host === 'vimeo.com';
  } catch {
    return false;
  }
}

export const vimeoProvider: MediaProviderPlugin = {
  id: 'vimeo',
  name: 'Vimeo',
  brandColor: '#1AB7EA',
  domains: ['vimeo.com', 'player.vimeo.com'],
  iconSvgPath:
    'M21.8 6.9c-.1 2.1-1.6 5-4.4 8.6-2.9 3.8-5.4 5.7-7.4 5.7-1.2 0-2.3-1.1-3.1-3.4l-1.7-6.2C4.5 9.3 3.9 8.2 3.1 8.2c-.2 0-.8.4-1.8 1.1L.2 7.9C1.3 6.9 2.4 6 3.5 5c1.5-1.3 2.6-2 3.4-2.1 1.8-.2 2.9 1 3.3 3.6.4 2.8.8 4.6 1 5.2.5 2.4 1.1 3.6 1.8 3.6.5 0 1.3-.8 2.3-2.5 1-1.6 1.6-2.9 1.7-3.8.1-1.4-.4-2.1-1.7-2.1-.6 0-1.2.1-1.9.4 1.2-4 3.6-5.9 7.1-5.8 2.6.1 3.8 1.8 3.7 5.4z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: VIMEO_CAPABILITIES,

  match(input: string): ParsedMediaRef | null {
    const url = safeParseUrl(input);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;

    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    let match: RegExpExecArray | null = null;
    if (host === 'player.vimeo.com') {
      match = VIMEO_PLAYER_PATH_RE.exec(url.pathname);
    } else if (host === 'vimeo.com') {
      match = VIMEO_WEB_PATH_RE.exec(url.pathname);
    } else {
      return null;
    }

    if (!match) return null;
    const videoId = match[1];
    const queryHash = url.searchParams.get('h');
    const hashParam = match[2] ?? (queryHash && VIMEO_HASH_RE.test(queryHash) ? queryHash : undefined);
    const extra: Record<string, string> = hashParam ? { h: hashParam } : {};
    return {
      providerId: 'vimeo',
      sourceId: videoId,
      canonicalUrl: `https://vimeo.com/${videoId}`,
      originalInput: input,
      startSeconds: parseVimeoTimeHash(url.hash),
      aspectHint: '16:9',
      extra,
    };
  },

  async fetchMetadata(ref: ParsedMediaRef, signal?: AbortSignal): Promise<Partial<ParsedMediaRef>> {
    try {
      const res = await fetch(
        `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(ref.canonicalUrl)}`,
        { signal }
      );
      if (!res.ok) return {};
      const data = (await res.json()) as { title?: string; thumbnail_url?: string; duration?: number };
      return {
        title: data.title,
        thumbnailUrl: data.thumbnail_url,
        durationSeconds: typeof data.duration === 'number' ? data.duration : undefined,
      };
    } catch {
      return {};
    }
  },

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv
  ): Promise<MediaProviderInstance> {
    if (!VIMEO_ID_RE.test(mediaRef.sourceId)) {
      throw new Error(`Invalid Vimeo video ID: "${mediaRef.sourceId}"`);
    }

    const listeners = new Set<(event: ProviderEvent) => void>();
    const emit = (event: ProviderEvent) => listeners.forEach((cb) => cb(event));

    let baseVolume = clamp(env.initialVolume, 0, 1);
    let duckMultiplier = 1;
    let state: ProviderPlaybackState = {
      status: 'loading',
      currentTime: mediaRef.startSeconds ?? 0,
      duration: mediaRef.durationSeconds ?? null,
      playbackRate: 1,
      volume: baseVolume,
      muted: env.initialMuted,
      bufferedAheadSeconds: 0,
      isLive: false,
      activeQualityId: 'auto',
      autoplayBlocked: false,
    };

    const params = new URLSearchParams({
      api: '1',
      playsinline: '1',
      dnt: '1',
      title: '0',
      byline: '0',
      portrait: '0',
      muted: env.initialMuted ? '1' : '0',
    });
    if (mediaRef.extra?.h && VIMEO_HASH_RE.test(mediaRef.extra.h)) {
      params.set('h', mediaRef.extra.h);
    }

    const iframe = document.createElement('iframe');
    iframe.src = `https://player.vimeo.com/video/${encodeURIComponent(mediaRef.sourceId)}?${params.toString()}`;
    iframe.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
    iframe.allowFullscreen = true;
    iframe.setAttribute('playsinline', '1');
    iframe.setAttribute('webkit-playsinline', '1');
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.pointerEvents = env.nativeControlsPassthrough ? 'auto' : 'none';
    container.replaceChildren(iframe);

    const post = (method: string, value?: unknown) => {
      const msg = value === undefined ? { method } : { method, value };
      iframe.contentWindow?.postMessage(JSON.stringify(msg), 'https://player.vimeo.com');
    };

    const updateState = (patch: Partial<ProviderPlaybackState>) => {
      state = { ...state, ...patch };
      emit({ type: 'stateChange', state });
    };

    const applyEffectiveVolume = () => {
      post('setVolume', clamp(baseVolume * duckMultiplier, 0, 1));
    };

    const onMessage = (ev: MessageEvent) => {
      if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
      if (!isAllowedVimeoOrigin(ev.origin)) return;
      let data: Record<string, unknown>;
      try {
        data = typeof ev.data === 'string' ? (JSON.parse(ev.data) as Record<string, unknown>) : (ev.data as Record<string, unknown>);
      } catch {
        return;
      }
      if (!data || typeof data !== 'object') return;
      const eventName = String(data.event ?? '');
      const payload = (data.data ?? {}) as Record<string, unknown>;

      if (eventName === 'ready') {
        ['play', 'pause', 'ended', 'timeupdate', 'bufferstart', 'bufferend', 'playbackratechange', 'error'].forEach(
          (name) => post('addEventListener', name)
        );
        applyEffectiveVolume();
        if (env.initialMuted) post('setMuted', true);
        if (mediaRef.startSeconds) post('setCurrentTime', mediaRef.startSeconds);
        updateState({ status: 'ready' });
        emit({ type: 'ready', duration: state.duration });
      } else if (eventName === 'play') {
        updateState({ status: 'playing', autoplayBlocked: false });
      } else if (eventName === 'pause') {
        updateState({ status: 'paused' });
      } else if (eventName === 'ended') {
        updateState({ status: 'ended' });
        emit({ type: 'ended' });
      } else if (eventName === 'bufferstart') {
        updateState({ status: 'buffering' });
        emit({ type: 'buffering', isBuffering: true });
      } else if (eventName === 'bufferend') {
        emit({ type: 'buffering', isBuffering: false });
      } else if (eventName === 'timeupdate') {
        const seconds = Number(payload.seconds ?? state.currentTime);
        const duration = typeof payload.duration === 'number' ? payload.duration : state.duration;
        state = { ...state, currentTime: seconds, duration };
        emit({ type: 'timeUpdate', currentTime: seconds, bufferedAheadSeconds: state.bufferedAheadSeconds });
      } else if (eventName === 'playbackratechange' && typeof payload.playbackRate === 'number') {
        updateState({ playbackRate: payload.playbackRate });
      } else if (eventName === 'error') {
        const message = String(payload.message ?? 'Vimeo playback error');
        updateState({ status: 'error', errorCode: 'VIMEO_ERR', errorMessage: message });
        emit({ type: 'error', code: 'VIMEO_ERR', message, recoverable: true });
      }
    };

    window.addEventListener('message', onMessage);

    const qualities: readonly QualityLevel[] = [{ id: 'auto', label: 'Auto (Vimeo)', isAuto: true }];

    return {
      providerId: 'vimeo',
      mediaRef,
      capabilities: VIMEO_CAPABILITIES,
      async play() {
        post('play');
      },
      async pause() {
        post('pause');
      },
      async seek(seconds: number) {
        post('setCurrentTime', Math.max(0, seconds));
      },
      async setPlaybackRate(rate: number) {
        post('setPlaybackRate', clamp(rate, 0.5, 2));
      },
      setVolume(volume: number) {
        baseVolume = clamp(volume, 0, 1);
        state = { ...state, volume: baseVolume };
        applyEffectiveVolume();
      },
      setMuted(muted: boolean) {
        state = { ...state, muted };
        post('setMuted', muted);
      },
      setDuckingMultiplier(multiplier: number) {
        duckMultiplier = clamp(multiplier, 0, 1);
        applyEffectiveVolume();
      },
      setNativeControlsPassthrough(enabled: boolean) {
        iframe.style.pointerEvents = enabled ? 'auto' : 'none';
      },
      setAspectFitMode(mode: AspectFitMode) {
        iframe.style.objectFit = mode === 'fill' ? 'cover' : 'contain';
      },
      getQualityLevels: () => qualities,
      async setQuality() {},
      getTelemetry: (): ProviderTelemetry => ({
        bufferedAheadSeconds: state.bufferedAheadSeconds,
        sourceLabel: 'Vimeo Embed',
      }),
      getState: () => state,
      onEvent(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      destroy() {
        window.removeEventListener('message', onMessage);
        listeners.clear();
        iframe.remove();
      },
    };
  },
};

export default vimeoProvider;
