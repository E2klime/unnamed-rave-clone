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

const OKRU_CAPABILITIES: ProviderCapabilities = {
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

const OKRU_PATH_RE = /^\/(video|live|videoembed)\/(\d+)\/?$/i;
const OKRU_ID_RE = /^\d+$/;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isOkruHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return (
    host === 'ok.ru' ||
    host === 'm.ok.ru' ||
    host === 'odnoklassniki.ru' ||
    host === 'm.odnoklassniki.ru'
  );
}

function isAllowedOkruOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'ok.ru' ||
      host.endsWith('.ok.ru') ||
      host === 'odnoklassniki.ru' ||
      host.endsWith('.odnoklassniki.ru')
    );
  } catch {
    return false;
  }
}

export const okruProvider: MediaProviderPlugin = {
  id: 'okru',
  name: 'OK.ru',
  brandColor: '#EE8208',
  domains: ['ok.ru', 'm.ok.ru', 'odnoklassniki.ru'],
  iconSvgPath:
    'M12 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zm0 6.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm4.8 4.4c-.4-.6-1.2-.8-1.8-.4-1.8 1.2-4.2 1.2-6 0-.6-.4-1.4-.2-1.8.4-.4.6-.2 1.4.4 1.8 1 .7 2.1 1.1 3.3 1.3l-2.6 2.8c-.5.5-.5 1.3 0 1.8.5.5 1.3.5 1.8 0L12 19.1l1.9 2c.5.5 1.3.5 1.8 0 .5-.5.5-1.3 0-1.8l-2.6-2.8c1.2-.2 2.3-.6 3.3-1.3.6-.4.8-1.2.4-1.8z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: OKRU_CAPABILITIES,

  match(input: string): ParsedMediaRef | null {
    const url = safeParseUrl(input);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
    if (!isOkruHost(url.hostname)) return null;

    const match = OKRU_PATH_RE.exec(url.pathname);
    if (!match) return null;
    const kind = match[1].toLowerCase();
    const videoId = match[2];
    const isLive = kind === 'live';
    return {
      providerId: 'okru',
      sourceId: videoId,
      canonicalUrl: `https://ok.ru/${isLive ? 'live' : 'video'}/${videoId}`,
      originalInput: input,
      isLive,
      aspectHint: '16:9',
    };
  },

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv
  ): Promise<MediaProviderInstance> {
    if (!OKRU_ID_RE.test(mediaRef.sourceId)) {
      throw new Error(`Invalid OK.ru video ID: "${mediaRef.sourceId}"`);
    }

    const listeners = new Set<(event: ProviderEvent) => void>();
    const emit = (event: ProviderEvent) => listeners.forEach((cb) => cb(event));

    let baseVolume = clamp(env.initialVolume, 0, 1);
    let duckMultiplier = 1;
    const isLive = Boolean(mediaRef.isLive);

    const capabilities: ProviderCapabilities = {
      ...OKRU_CAPABILITIES,
      isLive,
      canSeek: !isLive,
    };

    let state: ProviderPlaybackState = {
      status: 'loading',
      currentTime: mediaRef.startSeconds ?? 0,
      duration: mediaRef.durationSeconds ?? null,
      playbackRate: 1,
      volume: baseVolume,
      muted: env.initialMuted,
      bufferedAheadSeconds: 0,
      isLive,
      activeQualityId: 'auto',
      autoplayBlocked: false,
    };

    const params = new URLSearchParams({
      nochat: '1',
      autoplay: '0',
      playsinline: '1',
      muted: env.initialMuted ? '1' : '0',
    });

    const iframe = document.createElement('iframe');
    iframe.src = `https://ok.ru/videoembed/${encodeURIComponent(mediaRef.sourceId)}?${params.toString()}`;
    iframe.allow = 'autoplay; fullscreen; picture-in-picture; encrypted-media';
    iframe.allowFullscreen = true;
    iframe.setAttribute('playsinline', '1');
    iframe.setAttribute('webkit-playsinline', '1');
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.pointerEvents = env.nativeControlsPassthrough ? 'auto' : 'none';
    container.replaceChildren(iframe);

    const post = (payload: Record<string, unknown>) => {
      iframe.contentWindow?.postMessage(JSON.stringify(payload), 'https://ok.ru');
    };

    const updateState = (patch: Partial<ProviderPlaybackState>) => {
      state = { ...state, ...patch };
      emit({ type: 'stateChange', state });
    };

    const applyEffectiveVolume = () => {
      post({ type: 'setVolume', volume: clamp(baseVolume * duckMultiplier, 0, 1) });
    };

    const onMessage = (ev: MessageEvent) => {
      if (!iframe.contentWindow || ev.source !== iframe.contentWindow) return;
      if (!isAllowedOkruOrigin(ev.origin)) return;
      let data: Record<string, unknown>;
      try {
        data = typeof ev.data === 'string' ? (JSON.parse(ev.data) as Record<string, unknown>) : (ev.data as Record<string, unknown>);
      } catch {
        return;
      }
      if (!data || typeof data !== 'object') return;
      const type = String(data.type ?? data.event ?? '').toLowerCase();

      if (type === 'ready') {
        applyEffectiveVolume();
        if (env.initialMuted) post({ type: 'mute' });
        updateState({ status: 'ready' });
        emit({ type: 'ready', duration: state.duration });
      } else if (type === 'started' || type === 'playing' || type === 'play') {
        updateState({ status: 'playing', autoplayBlocked: false });
      } else if (type === 'paused' || type === 'pause') {
        updateState({ status: 'paused' });
      } else if (type === 'ended' || type === 'complete') {
        updateState({ status: 'ended' });
        emit({ type: 'ended' });
      } else if (type === 'buffering') {
        const isBuffering = Boolean(data.buffering ?? true);
        updateState({ status: isBuffering ? 'buffering' : 'playing' });
        emit({ type: 'buffering', isBuffering });
      } else if (type === 'timeupdate' || typeof data.currentTime === 'number') {
        const currentTime = Number(data.currentTime ?? data.time ?? state.currentTime);
        const duration = typeof data.duration === 'number' ? data.duration : state.duration;
        state = { ...state, currentTime, duration };
        emit({ type: 'timeUpdate', currentTime, bufferedAheadSeconds: state.bufferedAheadSeconds });
      } else if (type === 'error') {
        const message = String(data.message ?? 'OK.ru playback error');
        updateState({ status: 'error', errorCode: 'OKRU_ERR', errorMessage: message });
        emit({ type: 'error', code: 'OKRU_ERR', message, recoverable: true });
      }
    };

    window.addEventListener('message', onMessage);

    const qualities: readonly QualityLevel[] = [{ id: 'auto', label: 'Auto (OK.ru)', isAuto: true }];

    return {
      providerId: 'okru',
      mediaRef,
      capabilities,
      async play() {
        post({ type: 'play' });
      },
      async pause() {
        post({ type: 'pause' });
      },
      async seek(seconds: number) {
        if (!isLive) post({ type: 'seek', time: Math.max(0, seconds) });
      },
      async setPlaybackRate() {},
      setVolume(volume: number) {
        baseVolume = clamp(volume, 0, 1);
        state = { ...state, volume: baseVolume };
        applyEffectiveVolume();
      },
      setMuted(muted: boolean) {
        state = { ...state, muted };
        post({ type: muted ? 'mute' : 'unmute' });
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
        sourceLabel: isLive ? 'OK.ru Live' : 'OK.ru Embed',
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

export default okruProvider;
