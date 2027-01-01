/**
 * Direct Media MediaProviderPlugin (HLS .m3u8 via hls.js, DASH .mpd, .mp4, .webm, .mkv, direct audio).
 * Includes:
 * - Automatic CORS-first + single non-CORS retry fallback before loadedmetadata so non-CORS MP4s always play
 * - Web Audio API Dialogue Normalizer (BiquadFilterNode + DynamicsCompressorNode) + smooth ducking GainNode
 * - Programmatic HLS quality selection, resolution cap, and audio track picker
 * - Styled synced .SRT / .VTT subtitle overlay with time offset
 * - Native Picture-in-Picture, Ambient Canvas source hook, and real getVideoPlaybackQuality() telemetry
 */
import Hls from 'hls.js';
import { deriveTitleFromUrl, extractStartTimeFromUrl, safeParseUrl } from '../shared';
import type {
  AspectFitMode,
  AspectHint,
  AudioTrackOption,
  MediaProviderInstance,
  MediaProviderPlugin,
  ParsedMediaRef,
  ProviderCapabilities,
  ProviderEvent,
  ProviderMountEnv,
  ProviderPlaybackState,
  ProviderTelemetry,
  QualityLevel,
  ResolutionCap,
  SubtitleStylePrefs,
  SubtitleTrackData,
} from '../types';
import { getActiveCues } from './subtitles';

const VIDEO_EXT_RE = /\.(m3u8|mpd|mp4|m4v|webm|mkv|mov|ogv)$/i;
const AUDIO_EXT_RE = /\.(mp3|m4a|aac|ogg|opus|wav|flac)$/i;

const MAX_HLS_NETWORK_RETRIES = 3;
const MAX_HLS_MEDIA_RETRIES = 2;

const DIRECT_BASE_CAPABILITIES: ProviderCapabilities = {
  isLive: false,
  canSeek: true,
  canSetPlaybackRate: true,
  canSelectQualityProgrammatically: true,
  requiresNativeControlsForQuality: false,
  supportsAudioDuckingGainNode: true,
  supportsAmbientCanvas: true,
  supportsSubtitles: true,
  supportsStreamChat: false,
  supportsPictureInPicture: true,
  supportsAudioOnlyMode: true,
};

const DEFAULT_SUBTITLE_STYLE: SubtitleStylePrefs = {
  enabled: true,
  fontSizePx: 20,
  bottomOffsetPct: 8,
  backgroundOpacity: 0.72,
  timeOffsetSeconds: 0,
};

function capToMaxHeight(cap: ResolutionCap): number | null {
  switch (cap) {
    case '360p':
      return 360;
    case '480p':
      return 480;
    case '720p':
      return 720;
    case '1080p':
      return 1080;
    case 'auto':
    case 'max':
    default:
      return null;
  }
}

function getBufferedAhead(video: HTMLVideoElement): number {
  const { buffered, currentTime } = video;
  if (!buffered || buffered.length === 0) return 0;
  for (let i = 0; i < buffered.length; i += 1) {
    const start = buffered.start(i);
    const end = buffered.end(i);
    if (currentTime >= start - 0.5 && currentTime <= end + 0.5) {
      return Math.max(0, end - currentTime);
    }
  }
  return 0;
}

function matchDirectMediaUrl(input: string): ParsedMediaRef | null {
  const url = safeParseUrl(input);
  if (!url) return null;

  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'blob:') {
    return null;
  }

  const pathname = url.pathname;
  const isVideo = VIDEO_EXT_RE.test(pathname);
  const isAudio = AUDIO_EXT_RE.test(pathname);
  const isHlsQuery =
    !isVideo &&
    !isAudio &&
    (url.searchParams.get('format')?.toLowerCase() === 'm3u8' ||
      url.searchParams.get('mime')?.startsWith('video/') === true ||
      url.searchParams.get('mime')?.startsWith('audio/') === true);

  if (!isVideo && !isAudio && !isHlsQuery) {
    return null;
  }

  const extMatch = /\.([a-z0-9]+)$/i.exec(pathname);
  const ext = extMatch ? extMatch[1].toLowerCase() : isHlsQuery ? 'm3u8' : 'mp4';
  const startSeconds = extractStartTimeFromUrl(url);
  const aspectHint: AspectHint = isAudio ? 'audio' : '16:9';

  return {
    providerId: 'direct-media',
    sourceId: url.toString(),
    canonicalUrl: url.toString(),
    originalInput: input,
    title: deriveTitleFromUrl(url.toString()),
    startSeconds,
    isLive: false,
    aspectHint,
    extra: {
      ext,
      kind: isAudio ? 'audio' : ext === 'm3u8' ? 'hls' : 'video',
    },
  };
}

export const directMediaProvider: MediaProviderPlugin = {
  id: 'direct-media',
  name: 'Direct Stream',
  brandColor: '#10B981',
  domains: [],
  iconSvgPath:
    'M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 18.5v-13zm5.5 3.2v6.6l5.8-3.3-5.8-3.3z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: DIRECT_BASE_CAPABILITIES,
  match: matchDirectMediaUrl,

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv,
  ): Promise<MediaProviderInstance> {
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

    const video = document.createElement('video');
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.preload = 'auto';
    video.controls = env.nativeControlsPassthrough;
    video.style.width = '100%';
    video.style.height = '100%';
    video.style.display = 'block';
    video.style.objectFit = env.aspectFitMode === 'fill' ? 'cover' : 'contain';

    // Subtitle overlay rendered cleanly via textContent
    const subtitleOverlay = document.createElement('div');
    subtitleOverlay.style.position = 'absolute';
    subtitleOverlay.style.left = '6%';
    subtitleOverlay.style.right = '6%';
    subtitleOverlay.style.bottom = `${(env.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE).bottomOffsetPct}%`;
    subtitleOverlay.style.display = 'flex';
    subtitleOverlay.style.flexDirection = 'column';
    subtitleOverlay.style.alignItems = 'center';
    subtitleOverlay.style.gap = '4px';
    subtitleOverlay.style.pointerEvents = 'none';
    subtitleOverlay.style.zIndex = '4';
    subtitleOverlay.style.textAlign = 'center';

    wrapper.appendChild(video);
    wrapper.appendChild(subtitleOverlay);
    container.replaceChildren(wrapper);

    let destroyed = false;
    let hls: Hls | null = null;
    let hlsNetworkRetries = 0;
    let hlsMediaRetries = 0;
    let hlsRetryTimer: number | null = null;
    let metadataLoaded = false;
    let corsAnonymousEnabled = true;
    let corsRetried = false;

    let volume = Math.max(0, Math.min(1, env.initialVolume));
    let duckMultiplier = 1;
    let muted = env.initialMuted;
    let dialogueNormalizerEnabled = env.dialogueNormalizerEnabled;
    let maxResolutionCap: ResolutionCap = env.maxResolutionCap;
    let audioOnlyMode = env.audioOnlyMode;

    let subtitleTracks: readonly SubtitleTrackData[] = env.sharedSubtitles ?? [];
    let activeSubtitleId: string | null = env.activeSubtitleId ?? null;
    let subtitleStyle: SubtitleStylePrefs = env.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE;
    let lastRenderedSubKey = '';

    let qualityLevels: QualityLevel[] = [{ id: 'auto', label: 'Auto', isAuto: true }];
    let audioTracks: AudioTrackOption[] = [];

    // Web Audio API graph (Dialogue Normalizer + smooth ducking GainNode)
    let audioCtx: AudioContext | null = null;
    let sourceNode: MediaElementAudioSourceNode | null = null;
    let highPassFilter: BiquadFilterNode | null = null;
    let presenceFilter: BiquadFilterNode | null = null;
    let compressor: DynamicsCompressorNode | null = null;
    let volumeGainNode: GainNode | null = null;
    let duckGainNode: GainNode | null = null;
    let webAudioAttached = false;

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

    const capabilities: ProviderCapabilities = {
      ...DIRECT_BASE_CAPABILITIES,
      isLive: Boolean(mediaRef.isLive),
    };

    const updateState = (patch: Partial<ProviderPlaybackState>): void => {
      state = { ...state, ...patch };
      emit({ type: 'stateChange', state });
    };

    const applyNormalizerGraph = (): void => {
      if (!audioCtx || !highPassFilter || !presenceFilter || !compressor) return;
      const now = audioCtx.currentTime;
      if (dialogueNormalizerEnabled) {
        highPassFilter.frequency.setTargetAtTime(85, now, 0.02);
        presenceFilter.gain.setTargetAtTime(3.5, now, 0.02);
        compressor.threshold.setTargetAtTime(-22, now, 0.02);
        compressor.ratio.setTargetAtTime(4, now, 0.02);
        compressor.knee.setTargetAtTime(18, now, 0.02);
      } else {
        highPassFilter.frequency.setTargetAtTime(10, now, 0.02);
        presenceFilter.gain.setTargetAtTime(0, now, 0.02);
        compressor.threshold.setTargetAtTime(0, now, 0.02);
        compressor.ratio.setTargetAtTime(1, now, 0.02);
        compressor.knee.setTargetAtTime(0, now, 0.02);
      }
    };

    const applyEffectiveAudio = (): void => {
      video.muted = muted;
      if (webAudioAttached && audioCtx && volumeGainNode && duckGainNode) {
        video.volume = 1;
        const now = audioCtx.currentTime;
        volumeGainNode.gain.setTargetAtTime(muted ? 0 : volume, now, 0.015);
        duckGainNode.gain.setTargetAtTime(duckMultiplier, now, 0.02);
      } else {
        video.volume = Math.max(0, Math.min(1, volume * duckMultiplier));
      }
    };

    const teardownWebAudioGraph = (): void => {
      try {
        sourceNode?.disconnect();
        highPassFilter?.disconnect();
        presenceFilter?.disconnect();
        compressor?.disconnect();
        volumeGainNode?.disconnect();
        duckGainNode?.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
      sourceNode = null;
      highPassFilter = null;
      presenceFilter = null;
      compressor = null;
      volumeGainNode = null;
      duckGainNode = null;
      webAudioAttached = false;
      if (audioCtx) {
        const ctxToClose = audioCtx;
        audioCtx = null;
        ctxToClose.close().catch(() => {});
      }
    };

    const ensureWebAudioGraph = (): void => {
      if (!corsAnonymousEnabled || webAudioAttached) return;
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxCtor) return;

      try {
        audioCtx = new AudioCtxCtor();
        sourceNode = audioCtx.createMediaElementSource(video);

        highPassFilter = audioCtx.createBiquadFilter();
        highPassFilter.type = 'highpass';
        highPassFilter.frequency.value = dialogueNormalizerEnabled ? 85 : 10;

        presenceFilter = audioCtx.createBiquadFilter();
        presenceFilter.type = 'peaking';
        presenceFilter.frequency.value = 2600;
        presenceFilter.Q.value = 1.1;
        presenceFilter.gain.value = dialogueNormalizerEnabled ? 3.5 : 0;

        compressor = audioCtx.createDynamicsCompressor();
        compressor.attack.value = 0.006;
        compressor.release.value = 0.2;

        volumeGainNode = audioCtx.createGain();
        volumeGainNode.gain.value = muted ? 0 : volume;

        duckGainNode = audioCtx.createGain();
        duckGainNode.gain.value = duckMultiplier;

        sourceNode
          .connect(highPassFilter)
          .connect(presenceFilter)
          .connect(compressor)
          .connect(volumeGainNode)
          .connect(duckGainNode)
          .connect(audioCtx.destination);

        webAudioAttached = true;
        applyNormalizerGraph();
        applyEffectiveAudio();
      } catch {
        // Degrade gracefully to HTMLVideoElement.volume ducking
        webAudioAttached = false;
      }
    };

    const renderSubtitles = (): void => {
      if (!subtitleStyle.enabled || !activeSubtitleId) {
        if (lastRenderedSubKey !== '') {
          lastRenderedSubKey = '';
          subtitleOverlay.replaceChildren();
        }
        return;
      }

      const activeTrack = subtitleTracks.find((t) => t.id === activeSubtitleId);
      if (!activeTrack) {
        if (lastRenderedSubKey !== '') {
          lastRenderedSubKey = '';
          subtitleOverlay.replaceChildren();
        }
        return;
      }

      const cues = getActiveCues(
        activeTrack.cues,
        video.currentTime,
        subtitleStyle.timeOffsetSeconds,
      );
      const key = `${activeTrack.id}:${subtitleStyle.fontSizePx}:${subtitleStyle.bottomOffsetPct}:${subtitleStyle.backgroundOpacity}:${cues.map((c) => c.id).join(',')}`;
      if (key === lastRenderedSubKey) return;
      lastRenderedSubKey = key;

      subtitleOverlay.style.bottom = `${subtitleStyle.bottomOffsetPct}%`;
      subtitleOverlay.replaceChildren();

      for (const cue of cues) {
        const lineBox = document.createElement('div');
        lineBox.textContent = cue.text;
        lineBox.style.whiteSpace = 'pre-line';
        lineBox.style.fontSize = `${subtitleStyle.fontSizePx}px`;
        lineBox.style.lineHeight = '1.35';
        lineBox.style.fontWeight = '500';
        lineBox.style.color = '#FFFFFF';
        lineBox.style.backgroundColor = `rgba(10, 10, 12, ${Math.max(0, Math.min(1, subtitleStyle.backgroundOpacity))})`;
        lineBox.style.padding = '3px 10px';
        lineBox.style.borderRadius = '6px';
        lineBox.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.85)';
        lineBox.style.maxWidth = '100%';
        subtitleOverlay.appendChild(lineBox);
      }
    };

    const applyResolutionCapToHls = (): void => {
      if (!hls) return;
      const maxH = capToMaxHeight(maxResolutionCap);
      if (maxH === null) {
        hls.autoLevelCapping = -1;
        return;
      }
      let bestCapIdx = -1;
      for (let i = 0; i < hls.levels.length; i += 1) {
        const lvl = hls.levels[i];
        if ((lvl.height || 0) <= maxH) {
          bestCapIdx = i;
        }
      }
      hls.autoLevelCapping = bestCapIdx;
    };

    const applyAudioOnlyStyle = (): void => {
      video.style.opacity = audioOnlyMode ? '0' : '1';
      if (hls && hls.levels.length > 0 && audioOnlyMode) {
        // Pick lowest bitrate level to conserve bandwidth in Audio-Only mode
        let lowestIdx = 0;
        for (let i = 1; i < hls.levels.length; i += 1) {
          if (hls.levels[i].bitrate < hls.levels[lowestIdx].bitrate) {
            lowestIdx = i;
          }
        }
        hls.currentLevel = lowestIdx;
      } else if (hls && !audioOnlyMode && state.activeQualityId === 'auto') {
        hls.currentLevel = -1;
      }
    };

    const isHlsUrl =
      mediaRef.extra?.kind === 'hls' ||
      mediaRef.canonicalUrl.toLowerCase().includes('.m3u8');

    const clearHlsRetryTimer = (): void => {
      if (hlsRetryTimer !== null) {
        window.clearTimeout(hlsRetryTimer);
        hlsRetryTimer = null;
      }
    };

    const attachSource = (useCorsAnonymous: boolean): void => {
      corsAnonymousEnabled = useCorsAnonymous;
      if (useCorsAnonymous) {
        video.crossOrigin = 'anonymous';
      } else {
        teardownWebAudioGraph();
        video.removeAttribute('crossorigin');
        applyEffectiveAudio();
        env.onAmbientCanvasSource?.(null);
      }

      clearHlsRetryTimer();
      hlsNetworkRetries = 0;
      hlsMediaRetries = 0;
      if (hls) {
        hls.destroy();
        hls = null;
      }

      if (isHlsUrl && Hls.isSupported()) {
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: true,
          backBufferLength: 60,
        });
        hls.loadSource(mediaRef.canonicalUrl);
        hls.attachMedia(video);

        hls.on(Hls.Events.MANIFEST_PARSED, (_ev, data) => {
          if (destroyed) return;
          hlsNetworkRetries = 0;
          hlsMediaRetries = 0;
          const mappedLevels: QualityLevel[] = [{ id: 'auto', label: 'Auto', isAuto: true }];
          data.levels.forEach((lvl, idx) => {
            const label = lvl.height
              ? `${lvl.height}p${lvl.frameRate && lvl.frameRate >= 50 ? Math.round(lvl.frameRate) : ''}`
              : `${Math.round(lvl.bitrate / 1000)} kbps`;
            mappedLevels.push({
              id: String(idx),
              label,
              width: lvl.width || undefined,
              height: lvl.height || undefined,
              fps: lvl.frameRate ? Math.round(lvl.frameRate) : undefined,
              bitrateKbps: Math.round(lvl.bitrate / 1000),
            });
          });
          qualityLevels = mappedLevels;
          applyResolutionCapToHls();
          applyAudioOnlyStyle();
          emit({ type: 'qualitiesChanged', levels: qualityLevels, activeId: state.activeQualityId });
        });

        hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, (_ev, data) => {
          if (destroyed) return;
          audioTracks = data.audioTracks.map((track, idx) => ({
            id: String(idx),
            label: track.name || track.lang || `Audio ${idx + 1}`,
            language: track.lang,
            isDefault: track.default,
          }));
          const activeId =
            hls && hls.audioTrack >= 0 ? String(hls.audioTrack) : audioTracks[0]?.id;
          updateState({ activeAudioTrackId: activeId });
          emit({ type: 'audioTracksChanged', tracks: audioTracks, activeId });
        });

        hls.on(Hls.Events.LEVEL_SWITCHED, () => {
          if (destroyed || !hls) return;
          const activeId = hls.autoLevelEnabled ? 'auto' : String(hls.currentLevel);
          updateState({ activeQualityId: activeId });
        });

        hls.on(Hls.Events.ERROR, (_ev, data) => {
          if (destroyed || !data.fatal || !hls) return;

          const failFatalHls = (details: string): void => {
            clearHlsRetryTimer();
            if (hls) {
              hls.destroy();
              hls = null;
            }
            const msg = `HLS fatal error: ${details}`;
            updateState({ status: 'error', errorCode: details, errorMessage: msg });
            emit({ type: 'error', code: details, message: msg, recoverable: false });
          };

          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            if (hlsNetworkRetries < MAX_HLS_NETWORK_RETRIES) {
              hlsNetworkRetries += 1;
              const backoffMs = 300 * Math.pow(2, hlsNetworkRetries - 1);
              clearHlsRetryTimer();
              hlsRetryTimer = window.setTimeout(() => {
                hlsRetryTimer = null;
                if (!destroyed && hls) {
                  hls.startLoad();
                }
              }, backoffMs);
            } else {
              failFatalHls(data.details);
            }
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            if (hlsMediaRetries < MAX_HLS_MEDIA_RETRIES) {
              hlsMediaRetries += 1;
              hls.recoverMediaError();
            } else {
              failFatalHls(data.details);
            }
          } else {
            failFatalHls(data.details);
          }
        });
      } else {
        video.src = mediaRef.canonicalUrl;
        video.load();
      }
    };

    // DOM video event bindings
    const onLoadedMetadata = (): void => {
      if (destroyed) return;
      metadataLoaded = true;
      const isLiveStream = !Number.isFinite(video.duration) || video.duration === Infinity;
      const duration = isLiveStream ? null : video.duration;
      if (mediaRef.startSeconds && mediaRef.startSeconds > 0 && !isLiveStream) {
        video.currentTime = Math.min(mediaRef.startSeconds, duration ?? mediaRef.startSeconds);
      }
      applyEffectiveAudio();
      env.onAttachVideoElement?.(video);
      if (corsAnonymousEnabled) {
        env.onAmbientCanvasSource?.(video);
      } else {
        env.onAmbientCanvasSource?.(null);
      }
      updateState({
        status: 'ready',
        duration,
        isLive: isLiveStream,
        currentTime: video.currentTime,
        bufferedAheadSeconds: getBufferedAhead(video),
      });
      emit({ type: 'ready', duration });
    };

    const onPlay = (): void => {
      if (destroyed) return;
      if (audioCtx && audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => {});
      }
      emit({ type: 'buffering', isBuffering: false });
      updateState({ status: 'playing', autoplayBlocked: false });
    };

    const onPause = (): void => {
      if (destroyed) return;
      if (!video.ended) {
        updateState({ status: 'paused' });
      }
    };

    const onWaiting = (): void => {
      if (destroyed) return;
      emit({ type: 'buffering', isBuffering: true });
      updateState({ status: 'buffering' });
    };

    const onPlaying = (): void => {
      if (destroyed) return;
      hlsNetworkRetries = 0;
      hlsMediaRetries = 0;
      emit({ type: 'buffering', isBuffering: false });
      updateState({ status: 'playing', autoplayBlocked: false });
    };

    const onEnded = (): void => {
      if (destroyed) return;
      emit({ type: 'buffering', isBuffering: false });
      updateState({ status: 'ended' });
      emit({ type: 'ended' });
    };

    const onTimeUpdate = (): void => {
      if (destroyed) return;
      const bufferedAheadSeconds = getBufferedAhead(video);
      state = {
        ...state,
        currentTime: video.currentTime,
        bufferedAheadSeconds,
      };
      renderSubtitles();
      emit({ type: 'timeUpdate', currentTime: video.currentTime, bufferedAheadSeconds });
    };

    const onRateChange = (): void => {
      if (destroyed) return;
      updateState({ playbackRate: video.playbackRate });
    };

    const onError = (): void => {
      if (destroyed) return;

      // Critical CORS fallback: if video failed before loadedmetadata while crossOrigin="anonymous" was set,
      // automatically retry ONCE without crossOrigin so non-CORS MP4/WebM streams play cleanly.
      if (!metadataLoaded && corsAnonymousEnabled && !corsRetried && !isHlsUrl) {
        corsRetried = true;
        attachSource(false);
        return;
      }

      const code = video.error ? String(video.error.code) : 'media_error';
      const msg = video.error?.message || 'Direct media playback error.';
      updateState({ status: 'error', errorCode: code, errorMessage: msg });
      emit({ type: 'error', code, message: msg, recoverable: false });
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('ratechange', onRateChange);
    video.addEventListener('error', onError);

    // Start loading with crossOrigin="anonymous" first
    attachSource(true);
    applyAudioOnlyStyle();

    return {
      providerId: 'direct-media',
      mediaRef,
      capabilities,

      async play(): Promise<void> {
        if (corsAnonymousEnabled) {
          ensureWebAudioGraph();
          if (audioCtx && audioCtx.state === 'suspended') {
            void audioCtx.resume().catch(() => {});
          }
        }
        applyEffectiveAudio();
        try {
          await video.play();
          updateState({ autoplayBlocked: false });
        } catch (err) {
          const isAutoplay =
            err instanceof DOMException &&
            (err.name === 'NotAllowedError' || err.name === 'AbortError');
          if (isAutoplay) {
            updateState({ autoplayBlocked: true });
            emit({
              type: 'autoplayBlocked',
              reason: 'Browser blocked unmuted autoplay until user gesture.',
            });
          } else {
            throw err;
          }
        }
      },

      async pause(): Promise<void> {
        video.pause();
      },

      async seek(seconds: number): Promise<void> {
        if (!Number.isFinite(seconds)) return;
        const clamped = Math.max(0, seconds);
        video.currentTime = clamped;
        renderSubtitles();
        updateState({ currentTime: clamped });
      },

      async setPlaybackRate(rate: number): Promise<void> {
        if (!Number.isFinite(rate)) return;
        const clamped = Math.max(0.25, Math.min(4, rate));
        video.playbackRate = clamped;
        updateState({ playbackRate: clamped });
      },

      setVolume(nextVolume: number): void {
        volume = Math.max(0, Math.min(1, nextVolume));
        applyEffectiveAudio();
        updateState({ volume });
      },

      setMuted(nextMuted: boolean): void {
        muted = nextMuted;
        applyEffectiveAudio();
        updateState({ muted });
      },

      setDuckingMultiplier(multiplier: number): void {
        duckMultiplier = Math.max(0, Math.min(1, multiplier));
        applyEffectiveAudio();
      },

      setNativeControlsPassthrough(enabled: boolean): void {
        video.controls = enabled;
      },

      setAspectFitMode(mode: AspectFitMode): void {
        video.style.objectFit = mode === 'fill' ? 'cover' : 'contain';
      },

      setAudioOnlyMode(enabled: boolean): void {
        audioOnlyMode = enabled;
        applyAudioOnlyStyle();
      },

      setDialogueNormalizer(enabled: boolean): void {
        dialogueNormalizerEnabled = enabled;
        if (enabled && corsAnonymousEnabled && !webAudioAttached) {
          ensureWebAudioGraph();
        }
        if (enabled && !video.paused && audioCtx && audioCtx.state === 'suspended') {
          void audioCtx.resume().catch(() => {});
        }
        applyNormalizerGraph();
      },

      setMaxResolutionCap(cap: ResolutionCap): void {
        maxResolutionCap = cap;
        applyResolutionCapToHls();
      },

      setSubtitles(
        tracks: readonly SubtitleTrackData[],
        activeId: string | null,
        style: SubtitleStylePrefs,
      ): void {
        subtitleTracks = tracks;
        activeSubtitleId = activeId;
        subtitleStyle = style;
        lastRenderedSubKey = '';
        renderSubtitles();
      },

      async requestPictureInPicture(): Promise<boolean> {
        try {
          if (document.pictureInPictureElement === video) {
            await document.exitPictureInPicture();
            return false;
          }
          if (typeof video.requestPictureInPicture === 'function') {
            await video.requestPictureInPicture();
            return true;
          }
        } catch {
          return false;
        }
        return false;
      },

      getVideoElement(): HTMLVideoElement | null {
        return video;
      },

      getQualityLevels(): readonly QualityLevel[] {
        return qualityLevels;
      },

      async setQuality(id: string): Promise<void> {
        if (!hls) return;
        if (id === 'auto') {
          hls.currentLevel = -1;
          updateState({ activeQualityId: 'auto' });
          return;
        }
        const levelIndex = Number(id);
        if (Number.isInteger(levelIndex) && levelIndex >= 0 && levelIndex < hls.levels.length) {
          hls.currentLevel = levelIndex;
          updateState({ activeQualityId: id });
        }
      },

      getAudioTracks(): readonly AudioTrackOption[] {
        return audioTracks;
      },

      async setAudioTrack(id: string): Promise<void> {
        if (!hls) return;
        const idx = Number(id);
        if (Number.isInteger(idx) && idx >= 0 && idx < hls.audioTracks.length) {
          hls.audioTrack = idx;
          updateState({ activeAudioTrackId: id });
        }
      },

      getTelemetry(): ProviderTelemetry {
        const quality =
          typeof video.getVideoPlaybackQuality === 'function'
            ? video.getVideoPlaybackQuality()
            : null;
        const activeHlsLevel =
          hls && hls.currentLevel >= 0 ? hls.levels[hls.currentLevel] : undefined;
        const width = video.videoWidth || activeHlsLevel?.width;
        const height = video.videoHeight || activeHlsLevel?.height;

        return {
          resolution: width && height ? `${width}x${height}` : undefined,
          fps: activeHlsLevel?.frameRate ? Math.round(activeHlsLevel.frameRate) : undefined,
          bitrateKbps: activeHlsLevel?.bitrate
            ? Math.round(activeHlsLevel.bitrate / 1000)
            : undefined,
          codecs: activeHlsLevel?.videoCodec || activeHlsLevel?.audioCodec || undefined,
          bufferedAheadSeconds: getBufferedAhead(video),
          droppedFrames: quality ? quality.droppedVideoFrames : undefined,
          totalFrames: quality ? quality.totalVideoFrames : undefined,
          liveLatencySeconds: hls && state.isLive ? hls.latency : undefined,
          sourceLabel: hls ? 'HLS Stream' : corsAnonymousEnabled ? 'Direct Video' : 'Direct Video (No-CORS)',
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
        video.removeEventListener('loadedmetadata', onLoadedMetadata);
        video.removeEventListener('play', onPlay);
        video.removeEventListener('pause', onPause);
        video.removeEventListener('waiting', onWaiting);
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('ended', onEnded);
        video.removeEventListener('timeupdate', onTimeUpdate);
        video.removeEventListener('ratechange', onRateChange);
        video.removeEventListener('error', onError);

        env.onAttachVideoElement?.(null);
        env.onAmbientCanvasSource?.(null);

        clearHlsRetryTimer();
        if (hls) {
          hls.destroy();
          hls = null;
        }
        video.pause();
        video.removeAttribute('src');
        video.load();

        teardownWebAudioGraph();
        listeners.clear();
        container.replaceChildren();
      },
    };
  },
};
