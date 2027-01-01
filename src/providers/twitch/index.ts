/**
 * Twitch MediaProviderPlugin using the Twitch Interactive Embed v1 SDK.
 * Supports live channels, VODs, and Clips, dynamic `parent` domain binding,
 * real `getPlaybackStats()` telemetry, programmatic quality selection, and Twitch IRC Stream Chat.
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

const TWITCH_SDK_SRC = 'https://player.twitch.tv/js/embed/v1.js';

interface TwitchQuality {
  name: string;
  group: string;
  bitrate?: number;
  width?: number;
  height?: number;
  framerate?: number;
}

interface TwitchPlaybackStats {
  backendVersion?: string;
  bufferSize?: number;
  codecs?: string;
  displayResolution?: string;
  fps?: number;
  hlsLatencyBroadcaster?: number;
  playbackRate?: number;
  skippedFrames?: number;
  videoResolution?: string;
}

interface TwitchPlayerApi {
  play(): void;
  pause(): void;
  seek(timestamp: number): void;
  setVolume(volume: number): void;
  getVolume(): number;
  setMuted(muted: boolean): void;
  getMuted(): boolean;
  getCurrentTime(): number;
  getDuration(): number;
  getQualities(): TwitchQuality[];
  getQuality(): string;
  setQuality(quality: string): void;
  getPlaybackStats(): TwitchPlaybackStats;
  addEventListener(event: string, cb: (...args: unknown[]) => void): void;
  removeEventListener?(event: string, cb: (...args: unknown[]) => void): void;
  isPaused(): boolean;
}

interface TwitchNamespace {
  Player: (new (
    element: HTMLElement | string,
    options: {
      width: string | number;
      height: string | number;
      channel?: string;
      video?: string;
      parent: string[];
      autoplay?: boolean;
      muted?: boolean;
      controls?: boolean;
      playsinline?: boolean;
      time?: string;
    },
  ) => TwitchPlayerApi) & {
    READY: string;
    PLAY: string;
    PLAYING: string;
    PAUSE: string;
    ENDED: string;
    BUFFERING?: string;
    ONLINE: string;
    OFFLINE: string;
    PLAYBACK_BLOCKED?: string;
  };
}

declare global {
  interface Window {
    Twitch?: TwitchNamespace;
  }
}

const TWITCH_BASE_CAPABILITIES: ProviderCapabilities = {
  isLive: true,
  canSeek: true,
  canSetPlaybackRate: false,
  canSelectQualityProgrammatically: true,
  requiresNativeControlsForQuality: false,
  supportsAudioDuckingGainNode: false,
  supportsAmbientCanvas: false,
  supportsSubtitles: false,
  supportsStreamChat: true,
  supportsPictureInPicture: false,
  supportsAudioOnlyMode: true,
};

const RESERVED_TWITCH_PATHS = new Set([
  'directory',
  'downloads',
  'jobs',
  'login',
  'messages',
  'payments',
  'p',
  'prime',
  'search',
  'settings',
  'signup',
  'subscriptions',
  'turbo',
  'wallet',
]);

function formatTwitchTimeParam(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return `${h}h${m}m${s}s`;
}

function getTwitchParentDomains(): string[] {
  if (typeof window === 'undefined') return ['localhost'];
  const host = window.location.hostname?.trim() || 'localhost';
  return [host];
}

const TWITCH_CHANNEL_RE = /^[a-z0-9_]{2,32}$/i;
const TWITCH_VOD_ID_RE = /^\d+$/;
const TWITCH_CLIP_SLUG_RE = /^[A-Za-z0-9_-]{2,128}$/;

function matchTwitchUrl(input: string): ParsedMediaRef | null {
  const url = safeParseUrl(input);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (
    host !== 'twitch.tv' &&
    host !== 'm.twitch.tv' &&
    host !== 'clips.twitch.tv' &&
    host !== 'player.twitch.tv'
  ) {
    return null;
  }

  const segments = url.pathname.split('/').filter(Boolean);
  const startSeconds = extractStartTimeFromUrl(url);

  // clips.twitch.tv/<slug> or clips.twitch.tv/embed?clip=<slug>
  if (host === 'clips.twitch.tv') {
    const slug = segments[0] === 'embed' ? url.searchParams.get('clip') : segments[0];
    if (!slug || !TWITCH_CLIP_SLUG_RE.test(slug)) return null;
    return {
      providerId: 'twitch',
      sourceId: slug,
      canonicalUrl: `https://clips.twitch.tv/${encodeURIComponent(slug)}`,
      originalInput: input,
      isLive: false,
      aspectHint: '16:9',
      extra: { kind: 'clip' },
    };
  }

  // player.twitch.tv/?channel=... or ?video=...
  if (host === 'player.twitch.tv') {
    const channel = url.searchParams.get('channel');
    const video = url.searchParams.get('video');
    if (video) {
      const cleanId = video.replace(/^v/i, '');
      if (!TWITCH_VOD_ID_RE.test(cleanId)) return null;
      return {
        providerId: 'twitch',
        sourceId: cleanId,
        canonicalUrl: `https://www.twitch.tv/videos/${cleanId}`,
        originalInput: input,
        startSeconds,
        isLive: false,
        aspectHint: '16:9',
        extra: { kind: 'vod' },
      };
    }
    if (channel) {
      const cleanChannel = channel.toLowerCase();
      if (!TWITCH_CHANNEL_RE.test(cleanChannel) || RESERVED_TWITCH_PATHS.has(cleanChannel)) {
        return null;
      }
      return {
        providerId: 'twitch',
        sourceId: cleanChannel,
        canonicalUrl: `https://www.twitch.tv/${encodeURIComponent(cleanChannel)}`,
        originalInput: input,
        title: channel,
        isLive: true,
        aspectHint: '16:9',
        channelName: cleanChannel,
        extra: { kind: 'channel' },
      };
    }
    return null;
  }

  // twitch.tv/videos/<id>
  if (segments[0] === 'videos' && segments[1] && TWITCH_VOD_ID_RE.test(segments[1])) {
    return {
      providerId: 'twitch',
      sourceId: segments[1],
      canonicalUrl: `https://www.twitch.tv/videos/${segments[1]}`,
      originalInput: input,
      startSeconds,
      isLive: false,
      aspectHint: '16:9',
      extra: { kind: 'vod' },
    };
  }

  // twitch.tv/<channel>/clip/<slug>
  if (segments[0] && segments[1] === 'clip' && segments[2]) {
    const channel = segments[0].toLowerCase();
    const slug = segments[2];
    if (!TWITCH_CHANNEL_RE.test(channel) || !TWITCH_CLIP_SLUG_RE.test(slug)) return null;
    return {
      providerId: 'twitch',
      sourceId: slug,
      canonicalUrl: `https://www.twitch.tv/${encodeURIComponent(channel)}/clip/${encodeURIComponent(slug)}`,
      originalInput: input,
      isLive: false,
      aspectHint: '16:9',
      channelName: channel,
      extra: { kind: 'clip' },
    };
  }

  // twitch.tv/<channel>
  if (segments.length >= 1) {
    const candidate = segments[0].toLowerCase();
    if (!RESERVED_TWITCH_PATHS.has(candidate) && TWITCH_CHANNEL_RE.test(candidate)) {
      return {
        providerId: 'twitch',
        sourceId: candidate,
        canonicalUrl: `https://www.twitch.tv/${encodeURIComponent(candidate)}`,
        originalInput: input,
        title: candidate,
        isLive: true,
        aspectHint: '16:9',
        channelName: candidate,
        extra: { kind: 'channel' },
      };
    }
  }

  return null;
}

function mapTwitchQualities(raw: TwitchQuality[]): QualityLevel[] {
  const levels: QualityLevel[] = [];
  for (const item of raw) {
    levels.push({
      id: item.group,
      label: item.name || item.group,
      width: item.width,
      height: item.height,
      fps: item.framerate ? Math.round(item.framerate) : undefined,
      bitrateKbps: item.bitrate ? Math.round(item.bitrate / 1000) : undefined,
      isAuto: item.group === 'auto',
    });
  }
  if (!levels.some((l) => l.id === 'auto')) {
    levels.unshift({ id: 'auto', label: 'Auto', isAuto: true });
  }
  return levels;
}

export const twitchProvider: MediaProviderPlugin = {
  id: 'twitch',
  name: 'Twitch',
  brandColor: '#9146FF',
  domains: ['twitch.tv', 'm.twitch.tv', 'clips.twitch.tv', 'player.twitch.tv'],
  iconSvgPath:
    'M4.3 2L2 6.2v13.6h4.9V22h2.8l2.2-2.2h3.5L22 13.2V2H4.3zm15.5 10.3l-3.1 3.1h-4.9l-2.6 2.6v-2.6H5.5V4.2h14.3v8.1zm-3.1-5.2v4.6h-1.9V7.1h1.9zm-4.9 0v4.6H9.9V7.1h1.9z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: TWITCH_BASE_CAPABILITIES,
  match: matchTwitchUrl,

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv,
  ): Promise<MediaProviderInstance> {
    const kind = mediaRef.extra?.kind ?? (mediaRef.isLive ? 'channel' : 'vod');
    const isLive = kind === 'channel';
    const isClip = kind === 'clip';

    if (isClip) {
      if (!TWITCH_CLIP_SLUG_RE.test(mediaRef.sourceId)) {
        throw new Error(`Invalid Twitch clip slug: "${mediaRef.sourceId}"`);
      }
    } else if (isLive) {
      if (!TWITCH_CHANNEL_RE.test(mediaRef.sourceId)) {
        throw new Error(`Invalid Twitch channel name: "${mediaRef.sourceId}"`);
      }
    } else if (!TWITCH_VOD_ID_RE.test(mediaRef.sourceId)) {
      throw new Error(`Invalid Twitch VOD ID: "${mediaRef.sourceId}"`);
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
    container.replaceChildren(wrapper);

    const capabilities: ProviderCapabilities = {
      ...TWITCH_BASE_CAPABILITIES,
      isLive,
      canSeek: !isLive && !isClip,
      canSelectQualityProgrammatically: !isClip,
      requiresNativeControlsForQuality: isClip,
      supportsStreamChat: Boolean(mediaRef.channelName),
    };

    let volume = Math.max(0, Math.min(1, env.initialVolume));
    let duckMultiplier = 1;
    let muted = env.initialMuted;
    let nativeControlsPassthrough = env.nativeControlsPassthrough;
    let aspectMode: AspectFitMode = env.aspectFitMode;
    let audioOnly = env.audioOnlyMode;
    let previousQualityBeforeAudioOnly = 'auto';
    let destroyed = false;

    let state: ProviderPlaybackState = {
      status: 'loading',
      currentTime: mediaRef.startSeconds ?? 0,
      duration: null,
      playbackRate: 1,
      volume,
      muted,
      bufferedAheadSeconds: 0,
      isLive,
      activeQualityId: 'auto',
      autoplayBlocked: false,
    };

    const updateState = (patch: Partial<ProviderPlaybackState>): void => {
      state = { ...state, ...patch };
      emit({ type: 'stateChange', state });
    };

    const parents = getTwitchParentDomains();

    // Twitch Clips require the dedicated clips.twitch.tv iframe embed
    if (isClip) {
      const iframe = document.createElement('iframe');
      const params = new URLSearchParams({
        clip: mediaRef.sourceId,
        autoplay: 'false',
        playsinline: '1',
      });
      for (const parent of parents) {
        params.append('parent', parent);
      }
      iframe.src = `https://clips.twitch.tv/embed?${params.toString()}`;
      iframe.style.width = '100%';
      iframe.style.height = '100%';
      iframe.style.border = '0';
      iframe.allowFullscreen = true;
      iframe.setAttribute('playsinline', '1');
      iframe.setAttribute('webkit-playsinline', '1');
      iframe.setAttribute('allow', 'autoplay; fullscreen');
      wrapper.appendChild(iframe);

      updateState({ status: 'ready' });
      emit({ type: 'ready', duration: null });

      return {
        providerId: 'twitch',
        mediaRef,
        capabilities,
        async play() {},
        async pause() {},
        async seek() {},
        async setPlaybackRate() {},
        setVolume(v) {
          volume = Math.max(0, Math.min(1, v));
          updateState({ volume });
        },
        setMuted(m) {
          muted = m;
          updateState({ muted });
        },
        setNativeControlsPassthrough(enabled) {
          nativeControlsPassthrough = enabled;
          iframe.style.pointerEvents = enabled ? 'auto' : 'none';
        },
        getQualityLevels: () => [{ id: 'auto', label: 'Auto', isAuto: true }],
        async setQuality() {},
        getTelemetry: () => ({
          bufferedAheadSeconds: 0,
          sourceLabel: 'Twitch Clip',
        }),
        getState: () => state,
        onEvent(cb) {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        destroy() {
          destroyed = true;
          listeners.clear();
          container.replaceChildren();
        },
      };
    }

    // Channels and VODs use the official Twitch Interactive Embed v1 SDK
    await loadExternalScript(TWITCH_SDK_SRC, { id: 'kadr-twitch-embed-sdk' });
    if (!window.Twitch?.Player) {
      throw new Error('Twitch Interactive Embed SDK failed to initialize.');
    }

    const hostEl = document.createElement('div');
    hostEl.style.width = '100%';
    hostEl.style.height = '100%';
    wrapper.appendChild(hostEl);

    const playerOptions: {
      width: string;
      height: string;
      channel?: string;
      video?: string;
      parent: string[];
      autoplay: boolean;
      muted: boolean;
      controls: boolean;
      playsinline: boolean;
      time?: string;
    } = {
      width: '100%',
      height: '100%',
      parent: parents,
      autoplay: false,
      muted,
      controls: nativeControlsPassthrough,
      playsinline: true,
    };

    if (isLive) {
      playerOptions.channel = mediaRef.sourceId;
    } else {
      playerOptions.video = mediaRef.sourceId;
      if (mediaRef.startSeconds && mediaRef.startSeconds > 0) {
        playerOptions.time = formatTwitchTimeParam(mediaRef.startSeconds);
      }
    }

    const player = new window.Twitch.Player(hostEl, playerOptions);
    const TwitchPlayer = window.Twitch.Player;

    let cachedQualities: QualityLevel[] = [{ id: 'auto', label: 'Auto', isAuto: true }];
    let lastStats: TwitchPlaybackStats = {};

    const syncIframePointerStyle = (): void => {
      const iframe = hostEl.querySelector('iframe');
      if (!iframe) return;
      iframe.style.width = '100%';
      iframe.style.height = '100%';
      iframe.style.border = '0';
      iframe.style.pointerEvents = nativeControlsPassthrough ? 'auto' : 'none';
      iframe.style.transform = aspectMode === 'fill' ? 'scale(1.18)' : 'none';
      iframe.setAttribute('playsinline', '1');
      iframe.setAttribute('webkit-playsinline', '1');
    };

    const applyEffectiveVolume = (): void => {
      try {
        player.setMuted(muted);
        if (!muted) {
          player.setVolume(Math.max(0, Math.min(1, volume * duckMultiplier)));
        }
      } catch {
        // Player may still be initializing
      }
    };

    const refreshQualities = (): void => {
      try {
        const raw = player.getQualities();
        if (Array.isArray(raw) && raw.length > 0) {
          cachedQualities = mapTwitchQualities(raw);
          const activeId = player.getQuality() || 'auto';
          updateState({ activeQualityId: activeId });
          emit({ type: 'qualitiesChanged', levels: cachedQualities, activeId });
        }
      } catch {
        // Ignore before player ready
      }
    };

    player.addEventListener(TwitchPlayer.READY, () => {
      if (destroyed) return;
      syncIframePointerStyle();
      applyEffectiveVolume();
      refreshQualities();
      if (audioOnly) {
        try {
          player.setQuality('audio_only');
        } catch {
          // Audio-only may not exist on all VODs
        }
      }
      const rawDuration = player.getDuration();
      const duration = !isLive && Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;
      updateState({ status: 'ready', duration });
      emit({ type: 'ready', duration });
    });

    player.addEventListener(TwitchPlayer.PLAYING, () => {
      if (destroyed) return;
      refreshQualities();
      emit({ type: 'buffering', isBuffering: false });
      updateState({ status: 'playing', autoplayBlocked: false });
    });

    player.addEventListener(TwitchPlayer.PLAY, () => {
      if (destroyed) return;
      updateState({ status: 'playing', autoplayBlocked: false });
    });

    player.addEventListener(TwitchPlayer.PAUSE, () => {
      if (destroyed) return;
      emit({ type: 'buffering', isBuffering: false });
      updateState({ status: 'paused' });
    });

    player.addEventListener(TwitchPlayer.ENDED, () => {
      if (destroyed) return;
      emit({ type: 'buffering', isBuffering: false });
      updateState({ status: 'ended' });
      emit({ type: 'ended' });
    });

    if (TwitchPlayer.BUFFERING) {
      player.addEventListener(TwitchPlayer.BUFFERING, () => {
        if (destroyed) return;
        emit({ type: 'buffering', isBuffering: true });
        updateState({ status: 'buffering' });
      });
    }

    if (TwitchPlayer.PLAYBACK_BLOCKED) {
      player.addEventListener(TwitchPlayer.PLAYBACK_BLOCKED, () => {
        if (destroyed) return;
        updateState({ autoplayBlocked: true });
        emit({ type: 'autoplayBlocked', reason: 'Twitch player autoplay was blocked by the browser.' });
      });
    }

    player.addEventListener(TwitchPlayer.OFFLINE, () => {
      if (destroyed) return;
      updateState({ status: 'idle' });
    });

    const pollTimer = window.setInterval(() => {
      if (destroyed) return;
      syncIframePointerStyle();
      try {
        const stats = player.getPlaybackStats();
        if (stats) {
          lastStats = stats;
        }
        const cur = player.getCurrentTime();
        const bufferedAheadSeconds =
          typeof lastStats.bufferSize === 'number' && Number.isFinite(lastStats.bufferSize)
            ? Math.max(0, lastStats.bufferSize)
            : state.bufferedAheadSeconds;
        const liveEdgeLatencySeconds =
          typeof lastStats.hlsLatencyBroadcaster === 'number' &&
          Number.isFinite(lastStats.hlsLatencyBroadcaster)
            ? Math.max(0, lastStats.hlsLatencyBroadcaster)
            : undefined;

        const currentTime = Number.isFinite(cur) ? cur : state.currentTime;
        state = {
          ...state,
          currentTime,
          bufferedAheadSeconds,
          liveEdgeLatencySeconds,
        };
        emit({ type: 'timeUpdate', currentTime, bufferedAheadSeconds });
      } catch {
        // Ignore transient reads before ready
      }
    }, 500);

    return {
      providerId: 'twitch',
      mediaRef,
      capabilities,

      async play(): Promise<void> {
        player.play();
      },

      async pause(): Promise<void> {
        player.pause();
      },

      async seek(seconds: number): Promise<void> {
        if (isLive || !Number.isFinite(seconds)) return;
        const clamped = Math.max(0, seconds);
        player.seek(clamped);
        updateState({ currentTime: clamped });
      },

      async setPlaybackRate(_rate: number): Promise<void> {
        // Twitch Interactive Embed SDK does not expose programmatic playbackRate control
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
        syncIframePointerStyle();
      },

      setAspectFitMode(mode: AspectFitMode): void {
        aspectMode = mode;
        syncIframePointerStyle();
      },

      setAudioOnlyMode(enabled: boolean): void {
        audioOnly = enabled;
        try {
          if (enabled) {
            previousQualityBeforeAudioOnly = state.activeQualityId || 'auto';
            player.setQuality('audio_only');
            updateState({ activeQualityId: 'audio_only' });
          } else {
            player.setQuality(previousQualityBeforeAudioOnly);
            updateState({ activeQualityId: previousQualityBeforeAudioOnly });
          }
        } catch {
          // Audio-only track may not be available
        }
      },

      getQualityLevels(): readonly QualityLevel[] {
        return cachedQualities;
      },

      async setQuality(id: string): Promise<void> {
        player.setQuality(id);
        updateState({ activeQualityId: id });
      },

      getTelemetry(): ProviderTelemetry {
        return {
          resolution: lastStats.videoResolution || lastStats.displayResolution,
          fps:
            typeof lastStats.fps === 'number' && Number.isFinite(lastStats.fps)
              ? Math.round(lastStats.fps)
              : undefined,
          bitrateKbps:
            typeof lastStats.playbackRate === 'number' && Number.isFinite(lastStats.playbackRate)
              ? Math.round(lastStats.playbackRate)
              : undefined,
          codecs: lastStats.codecs,
          bufferedAheadSeconds: state.bufferedAheadSeconds,
          droppedFrames:
            typeof lastStats.skippedFrames === 'number' && Number.isFinite(lastStats.skippedFrames)
              ? lastStats.skippedFrames
              : undefined,
          liveLatencySeconds: state.liveEdgeLatencySeconds,
          sourceLabel: isLive ? `Twitch Live (${mediaRef.sourceId})` : 'Twitch VOD',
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
        window.clearInterval(pollTimer);
        listeners.clear();
        container.replaceChildren();
      },
    };
  },
};
