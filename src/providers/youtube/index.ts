/**
 * YouTube MediaProviderPlugin using the official YouTube IFrame Player API.
 * Supports standard watch URLs, youtu.be, Shorts (9:16), Live streams, Playlists,
 * start timecodes, error 101/150 embed-blocked detection, and Native Controls Passthrough.
 */
import { extractStartTimeFromUrl, fetchOEmbedMetadata, loadExternalScript, safeParseUrl } from '../shared';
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

const YT_API_SRC = 'https://www.youtube.com/iframe_api';
const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_PLAYLIST_ID_RE = /^[A-Za-z0-9_-]{2,128}$/;

interface YTPlayerInstance {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  setPlaybackRate(suggestedRate: number): void;
  getPlaybackRate(): number;
  setVolume(volume: number): void;
  getVolume(): number;
  mute(): void;
  unMute(): void;
  isMuted(): boolean;
  getCurrentTime(): number;
  getDuration(): number;
  getVideoLoadedFraction(): number;
  getPlayerState(): number;
  getPlaybackQuality?(): string;
  getIframe(): HTMLIFrameElement;
  destroy(): void;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement | string,
    options: {
      width?: string | number;
      height?: string | number;
      videoId?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
        onError?: (event: { data: number; target: YTPlayerInstance }) => void;
        onPlaybackRateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
      };
    },
  ) => YTPlayerInstance;
  PlayerState: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytReadyPromise: Promise<YTNamespace> | null = null;

function ensureYouTubeApi(): Promise<YTNamespace> {
  if (typeof window !== 'undefined' && window.YT?.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytReadyPromise) {
    return ytReadyPromise;
  }

  ytReadyPromise = new Promise<YTNamespace>((resolve, reject) => {
    const previousCallback = window.onYouTubeIframeAPIReady;
    const finish = (): void => {
      if (window.YT?.Player) {
        resolve(window.YT);
      } else {
        ytReadyPromise = null;
        reject(new Error('YouTube IFrame API loaded without YT.Player.'));
      }
    };

    window.onYouTubeIframeAPIReady = () => {
      previousCallback?.();
      finish();
    };

    loadExternalScript(YT_API_SRC, { id: 'kadr-youtube-iframe-api' })
      .then(() => {
        if (window.YT?.Player) {
          finish();
        }
      })
      .catch((err) => {
        ytReadyPromise = null;
        reject(err);
      });
  });

  return ytReadyPromise;
}

const YOUTUBE_BASE_CAPABILITIES: ProviderCapabilities = {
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

function isYouTubeHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host === 'youtu.be'
  );
}

function matchYouTubeUrl(input: string): ParsedMediaRef | null {
  const url = safeParseUrl(input);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || !isYouTubeHost(url.hostname)) {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const segments = url.pathname.split('/').filter(Boolean);
  const startSeconds = extractStartTimeFromUrl(url);
  const rawPlaylistId = url.searchParams.get('list');
  const playlistId =
    rawPlaylistId && YT_PLAYLIST_ID_RE.test(rawPlaylistId) ? rawPlaylistId : undefined;

  let videoId: string | null = null;
  let isShort = false;
  let isLive = false;

  if (host === 'youtu.be') {
    videoId = segments[0] ?? null;
  } else if (segments[0] === 'watch') {
    videoId = url.searchParams.get('v');
  } else if (segments[0] === 'shorts' && segments[1]) {
    videoId = segments[1];
    isShort = true;
  } else if (segments[0] === 'live' && segments[1]) {
    videoId = segments[1];
    isLive = true;
  } else if ((segments[0] === 'embed' || segments[0] === 'v') && segments[1]) {
    videoId = segments[1];
  } else if (segments[0] === 'playlist' && playlistId) {
    return {
      providerId: 'youtube',
      sourceId: playlistId,
      canonicalUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
      originalInput: input,
      startSeconds,
      isLive: false,
      aspectHint: '16:9',
      playlistId,
      extra: { kind: 'playlist' },
    };
  }

  if (!videoId || !YT_VIDEO_ID_RE.test(videoId)) {
    return null;
  }

  const canonicalUrl = isShort
    ? `https://www.youtube.com/shorts/${videoId}`
    : isLive
      ? `https://www.youtube.com/live/${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`;

  return {
    providerId: 'youtube',
    sourceId: videoId,
    canonicalUrl,
    originalInput: input,
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    startSeconds,
    isLive,
    aspectHint: isShort ? '9:16' : '16:9',
    playlistId,
    extra: isShort ? { kind: 'short' } : isLive ? { kind: 'live' } : { kind: 'video' },
  };
}

function mapYtError(code: number): { message: string; embedBlocked: boolean; recoverable: boolean } {
  switch (code) {
    case 2:
      return { message: 'Invalid YouTube video identifier.', embedBlocked: false, recoverable: false };
    case 5:
      return { message: 'YouTube HTML5 player playback error.', embedBlocked: false, recoverable: true };
    case 100:
      return { message: 'Video not found or marked private.', embedBlocked: false, recoverable: false };
    case 101:
    case 150:
      return {
        message: 'Video owner disabled embedded playback (YouTube error 101/150).',
        embedBlocked: true,
        recoverable: false,
      };
    default:
      return { message: `YouTube player error (${code}).`, embedBlocked: false, recoverable: true };
  }
}

export const youtubeProvider: MediaProviderPlugin = {
  id: 'youtube',
  name: 'YouTube',
  brandColor: '#FF0000',
  domains: ['youtube.com', 'youtu.be', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com'],
  iconSvgPath:
    'M23.5 6.2a3 3 0 0 0-2.1-2.1C19.5 3.6 12 3.6 12 3.6s-7.5 0-9.4.5A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.1 2.1c1.9.5 9.4.5 9.4.5s7.5 0 9.4-.5a3 3 0 0 0 2.1-2.1A31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8zM9.6 15.6V8.4l6.3 3.6-6.3 3.6z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: YOUTUBE_BASE_CAPABILITIES,
  match: matchYouTubeUrl,
  fetchMetadata: fetchOEmbedMetadata,

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv,
  ): Promise<MediaProviderInstance> {
    const isPlaylistOnly = mediaRef.extra?.kind === 'playlist';
    if (isPlaylistOnly) {
      if (!YT_PLAYLIST_ID_RE.test(mediaRef.sourceId)) {
        throw new Error(`Invalid YouTube playlist ID: "${mediaRef.sourceId}"`);
      }
    } else if (!YT_VIDEO_ID_RE.test(mediaRef.sourceId)) {
      throw new Error(`Invalid YouTube video ID: "${mediaRef.sourceId}"`);
    }

    const YT = await ensureYouTubeApi();

    const listeners = new Set<(event: ProviderEvent) => void>();
    const pendingEmbedBlockedEvents: ProviderEvent[] = [];
    let hasHadSubscriber = false;
    const emit = (event: ProviderEvent): void => {
      if (!hasHadSubscriber && listeners.size === 0 && event.type === 'embedBlocked') {
        pendingEmbedBlockedEvents.push(event);
        return;
      }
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

    const mountNode = document.createElement('div');
    mountNode.style.width = '100%';
    mountNode.style.height = '100%';
    wrapper.appendChild(mountNode);
    container.replaceChildren(wrapper);

    let volume = Math.max(0, Math.min(1, env.initialVolume));
    let duckMultiplier = 1;
    let muted = env.initialMuted;
    let nativeControlsPassthrough = env.nativeControlsPassthrough;
    let destroyed = false;
    let playerReady = false;
    let programmaticActionUntil = 0;
    let player: YTPlayerInstance | null = null;
    let pollTimer: number | null = null;
    let aspectMode: AspectFitMode = env.aspectFitMode;

    const capabilities: ProviderCapabilities = {
      ...YOUTUBE_BASE_CAPABILITIES,
      isLive: Boolean(mediaRef.isLive),
    };

    let state: ProviderPlaybackState = {
      status: 'loading',
      currentTime: mediaRef.startSeconds ?? 0,
      duration: mediaRef.durationSeconds ?? null,
      playbackRate: 1,
      volume,
      muted,
      bufferedAheadSeconds: 0,
      isLive: Boolean(mediaRef.isLive),
      activeQualityId: 'auto',
      autoplayBlocked: false,
    };

    const updateState = (patch: Partial<ProviderPlaybackState>): void => {
      state = { ...state, ...patch };
      emit({ type: 'stateChange', state });
    };

    const markProgrammatic = (windowMs = 600): void => {
      programmaticActionUntil = Date.now() + windowMs;
    };

    const applyIframeStyle = (): void => {
      const iframe = player?.getIframe();
      if (!iframe) return;
      iframe.style.width = '100%';
      iframe.style.height = '100%';
      iframe.style.border = '0';
      iframe.style.display = 'block';
      iframe.style.pointerEvents = nativeControlsPassthrough ? 'auto' : 'none';
      iframe.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
      iframe.setAttribute('playsinline', '1');
      iframe.setAttribute('webkit-playsinline', '1');
      if (aspectMode === 'fill') {
        iframe.style.transform = 'scale(1.18)';
        iframe.style.transformOrigin = 'center center';
      } else {
        iframe.style.transform = 'none';
      }
    };

    const applyEffectiveVolume = (): void => {
      if (!player || !playerReady) return;
      try {
        if (muted) {
          player.mute();
        } else {
          player.unMute();
          player.setVolume(Math.round(Math.max(0, Math.min(1, volume * duckMultiplier)) * 100));
        }
      } catch {
        // Player may be transitioning
      }
    };

    const computeBufferedAhead = (): number => {
      if (!player || !playerReady) return 0;
      try {
        const dur = player.getDuration();
        const cur = player.getCurrentTime();
        const frac = player.getVideoLoadedFraction();
        if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(frac)) return 0;
        return Math.max(0, dur * frac - cur);
      } catch {
        return 0;
      }
    };

    const playerVars: Record<string, string | number> = {
      playsinline: 1,
      enablejsapi: 1,
      rel: 0,
      modestbranding: 1,
      iv_load_policy: 3,
      fs: 0,
      controls: 1,
    };

    if (typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null') {
      playerVars.origin = window.location.origin;
    }
    if (mediaRef.startSeconds && mediaRef.startSeconds > 0) {
      playerVars.start = Math.floor(mediaRef.startSeconds);
    }
    if (mediaRef.playlistId && YT_PLAYLIST_ID_RE.test(mediaRef.playlistId)) {
      playerVars.list = mediaRef.playlistId;
      playerVars.listType = 'playlist';
    }

    await new Promise<void>((resolveReady) => {
      let resolved = false;
      const done = (): void => {
        if (!resolved) {
          resolved = true;
          resolveReady();
        }
      };

      const readyTimeout = window.setTimeout(done, 10_000);

      player = new YT.Player(mountNode, {
        width: '100%',
        height: '100%',
        videoId: isPlaylistOnly ? undefined : mediaRef.sourceId,
        playerVars,
        events: {
          onReady: (ev) => {
            if (destroyed) return;
            window.clearTimeout(readyTimeout);
            player = ev.target;
            playerReady = true;
            applyIframeStyle();
            applyEffectiveVolume();

            const rawDuration = player.getDuration();
            const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;
            updateState({
              status: 'ready',
              duration,
              currentTime: player.getCurrentTime() || mediaRef.startSeconds || 0,
            });
            emit({ type: 'ready', duration });
            done();
          },
          onStateChange: (ev) => {
            if (destroyed || !player) return;
            const code = ev.data;
            const currentTime = player.getCurrentTime() || state.currentTime;
            const rawDuration = player.getDuration();
            const duration =
              Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : state.duration;
            const bufferedAheadSeconds = computeBufferedAhead();

            let nextStatus: ProviderPlaybackStatus = state.status;
            if (code === YT.PlayerState.PLAYING) {
              nextStatus = 'playing';
              emit({ type: 'buffering', isBuffering: false });
              if (nativeControlsPassthrough && Date.now() > programmaticActionUntil) {
                emit({ type: 'userInteraction', action: 'play', timeSeconds: currentTime });
              }
            } else if (code === YT.PlayerState.PAUSED) {
              nextStatus = 'paused';
              emit({ type: 'buffering', isBuffering: false });
              if (nativeControlsPassthrough && Date.now() > programmaticActionUntil) {
                emit({ type: 'userInteraction', action: 'pause', timeSeconds: currentTime });
              }
            } else if (code === YT.PlayerState.BUFFERING) {
              nextStatus = 'buffering';
              emit({ type: 'buffering', isBuffering: true });
            } else if (code === YT.PlayerState.ENDED) {
              nextStatus = 'ended';
              emit({ type: 'buffering', isBuffering: false });
              emit({ type: 'ended' });
            } else if (code === YT.PlayerState.CUED) {
              nextStatus = 'ready';
            }

            updateState({
              status: nextStatus,
              currentTime,
              duration,
              bufferedAheadSeconds,
              autoplayBlocked: false,
            });
          },
          onPlaybackRateChange: (ev) => {
            if (destroyed) return;
            updateState({ playbackRate: ev.data || 1 });
          },
          onError: (ev) => {
            if (destroyed) return;
            window.clearTimeout(readyTimeout);
            const mapped = mapYtError(ev.data);
            updateState({
              status: 'error',
              errorCode: String(ev.data),
              errorMessage: mapped.message,
            });
            if (mapped.embedBlocked) {
              emit({
                type: 'embedBlocked',
                code: String(ev.data),
                message: mapped.message,
                suggestTabCapture: true,
              });
            }
            emit({
              type: 'error',
              code: String(ev.data),
              message: mapped.message,
              recoverable: mapped.recoverable,
            });
            done();
          },
        },
      });
    });

    pollTimer = window.setInterval(() => {
      if (destroyed || !player || !playerReady) return;
      try {
        const cur = player.getCurrentTime();
        const bufferedAheadSeconds = computeBufferedAhead();
        if (Number.isFinite(cur)) {
          if (
            nativeControlsPassthrough &&
            Date.now() > programmaticActionUntil &&
            Math.abs(cur - state.currentTime) > 1.8
          ) {
            emit({ type: 'userInteraction', action: 'seek', timeSeconds: cur });
          }
          state = {
            ...state,
            currentTime: cur,
            bufferedAheadSeconds,
          };
          emit({ type: 'timeUpdate', currentTime: cur, bufferedAheadSeconds });
        }
      } catch {
        // Ignore transient iframe state reads
      }
    }, 250);

    const instance: MediaProviderInstance = {
      providerId: 'youtube',
      mediaRef,
      capabilities,

      async play(): Promise<void> {
        if (!player || !playerReady) return;
        markProgrammatic();
        player.playVideo();
      },

      async pause(): Promise<void> {
        if (!player || !playerReady) return;
        markProgrammatic();
        player.pauseVideo();
      },

      async seek(seconds: number): Promise<void> {
        if (!player || !playerReady || !Number.isFinite(seconds)) return;
        const clamped = Math.max(0, seconds);
        markProgrammatic(900);
        player.seekTo(clamped, true);
        updateState({ currentTime: clamped });
      },

      async setPlaybackRate(rate: number): Promise<void> {
        if (!player || !playerReady || !Number.isFinite(rate)) return;
        const clamped = Math.max(0.25, Math.min(2, rate));
        player.setPlaybackRate(clamped);
        updateState({ playbackRate: clamped });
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
        return [{ id: 'auto', label: 'Auto (YouTube)', isAuto: true }];
      },

      async setQuality(_id: string): Promise<void> {
        // YouTube IFrame API deprecated programmatic setPlaybackQuality;
        // users toggle Native Controls Passthrough to select 1080p/4K directly.
      },

      getTelemetry(): ProviderTelemetry {
        const qualityTag = playerReady ? player?.getPlaybackQuality?.() : undefined;
        return {
          resolution: qualityTag && qualityTag !== 'unknown' ? qualityTag : undefined,
          bufferedAheadSeconds: state.bufferedAheadSeconds,
          sourceLabel: mediaRef.isLive ? 'YouTube Live' : 'YouTube IFrame',
        };
      },

      getState(): ProviderPlaybackState {
        return state;
      },

      onEvent(cb: (event: ProviderEvent) => void): () => void {
        const isFirstSubscriber = !hasHadSubscriber;
        hasHadSubscriber = true;
        listeners.add(cb);
        if (isFirstSubscriber && pendingEmbedBlockedEvents.length > 0) {
          const drained = pendingEmbedBlockedEvents.splice(0, pendingEmbedBlockedEvents.length);
          for (const ev of drained) {
            cb(ev);
          }
        }
        return () => {
          listeners.delete(cb);
        };
      },

      destroy(): void {
        if (destroyed) return;
        destroyed = true;
        pendingEmbedBlockedEvents.length = 0;
        if (pollTimer !== null) {
          window.clearInterval(pollTimer);
          pollTimer = null;
        }
        listeners.clear();
        try {
          player?.destroy();
        } catch {
          // Ignore teardown errors if DOM was already unmounted
        }
        player = null;
        container.replaceChildren();
      },
    };

    return instance;
  },
};
