/**
 * Local File & Tab Share MediaProviderPlugin (Dual Mode):
 * - Mode A (Zero-Upload Hash-Match): verifies partial SHA-256 over first/middle/last 2 MB + byte length
 *   and plays the user's own local file natively at zero upload bandwidth cost.
 * - Mode B (Host P2P WebRTC Stream): captures local `<video>.captureStream()` or desktop tab/screen via
 *   `navigator.mediaDevices.getDisplayMedia({ video, audio: true })` with live resolution/FPS/bitrate controls,
 *   and plays incoming Host `MediaStream` for remote viewers.
 */
import type {
  AspectFitMode,
  LocalFileFingerprint,
  MediaProviderInstance,
  MediaProviderPlugin,
  ParsedMediaRef,
  ProviderCapabilities,
  ProviderEvent,
  ProviderMountEnv,
  ProviderPlaybackState,
  ProviderTelemetry,
  QualityLevel,
  SubtitleStylePrefs,
  SubtitleTrackData,
  WebRtcBroadcastConfig,
} from '../types';
import { getActiveCues } from '../direct-media/subtitles';
import { computeFileFingerprint, verifyFileFingerprint } from './fingerprint';

export { computeFileFingerprint, verifyFileFingerprint, FINGERPRINT_SLICE_BYTES } from './fingerprint';

const LOCAL_BASE_CAPABILITIES: ProviderCapabilities = {
  isLive: false,
  canSeek: true,
  canSetPlaybackRate: true,
  canSelectQualityProgrammatically: false,
  requiresNativeControlsForQuality: false,
  supportsAudioDuckingGainNode: false,
  supportsAmbientCanvas: true,
  supportsSubtitles: true,
  supportsStreamChat: false,
  supportsPictureInPicture: true,
  supportsAudioOnlyMode: true,
};

const DEFAULT_BROADCAST_CONFIG: WebRtcBroadcastConfig = {
  sourceKind: 'display-media',
  maxWidth: 1920,
  maxHeight: 1080,
  maxFps: 30,
  maxBitrateKbps: 4500,
  includeAudio: true,
};

const DEFAULT_SUBTITLE_STYLE: SubtitleStylePrefs = {
  enabled: true,
  fontSizePx: 20,
  bottomOffsetPct: 8,
  backgroundOpacity: 0.72,
  timeOffsetSeconds: 0,
};

/**
 * Create a `ParsedMediaRef` from a user-selected local `File` for Mode A (Hash-Match) or Mode B (WebRTC Broadcast).
 */
export async function createLocalFileMediaRef(
  file: File,
  mode: 'hash-match' | 'webrtc-broadcast' = 'hash-match',
): Promise<ParsedMediaRef> {
  const fingerprint = await computeFileFingerprint(file);
  const canonicalUrl = `local://${mode}/${fingerprint.partialSha256Hex}?size=${fingerprint.byteLength}&name=${encodeURIComponent(fingerprint.fileName)}`;
  const isAudio = file.type.startsWith('audio/');
  return {
    providerId: 'local-file',
    sourceId: fingerprint.partialSha256Hex,
    canonicalUrl,
    originalInput: canonicalUrl,
    title: file.name,
    isLive: mode === 'webrtc-broadcast',
    aspectHint: isAudio ? 'audio' : '16:9',
    localFingerprint: fingerprint,
    extra: {
      mode,
      fileName: file.name,
    },
  };
}

/**
 * Create a `ParsedMediaRef` for Host desktop/tab capture broadcast (`getDisplayMedia`).
 */
export function createTabShareMediaRef(title = 'Host Screen Share'): ParsedMediaRef {
  const sessionId = `tab-${Date.now().toString(36)}`;
  const canonicalUrl = `tab-share://${sessionId}`;
  return {
    providerId: 'local-file',
    sourceId: sessionId,
    canonicalUrl,
    originalInput: canonicalUrl,
    title,
    isLive: true,
    aspectHint: '16:9',
    extra: {
      mode: 'display-media',
    },
  };
}

/**
 * Apply live bitrate/fps parameters from `WebRtcBroadcastConfig` directly to an active `RTCRtpSender`.
 */
export async function applyBroadcastConfigToRtpSender(
  sender: RTCRtpSender,
  config: WebRtcBroadcastConfig,
): Promise<void> {
  if (!sender.track || sender.track.kind !== 'video') return;
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0].maxBitrate = Math.max(250, config.maxBitrateKbps) * 1000;
    params.encodings[0].maxFramerate = config.maxFps;
    await sender.setParameters(params);
  } catch {
    // Some browsers disallow mutating specific RTCRtpSender encoding fields
  }
}

function matchLocalInput(input: string): ParsedMediaRef | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (/^(?:tab-share|display-media):\/\//i.test(trimmed)) {
    const id = trimmed.replace(/^(?:tab-share|display-media):\/\//i, '') || 'live';
    return {
      providerId: 'local-file',
      sourceId: id,
      canonicalUrl: trimmed,
      originalInput: input,
      title: 'Host Screen Share',
      isLive: true,
      aspectHint: '16:9',
      extra: { mode: 'display-media' },
    };
  }

  if (/^(?:local|kadr-local):\/\//i.test(trimmed)) {
    try {
      const normalized = trimmed.replace(/^(?:local|kadr-local):\/\//i, 'https://local.kadr/');
      const parsed = new URL(normalized);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const mode = segments[0] === 'webrtc-broadcast' ? 'webrtc-broadcast' : 'hash-match';
      const hash = segments[1] ?? segments[0] ?? 'local';
      const byteLength = Number(parsed.searchParams.get('size') ?? 0);
      const fileName = parsed.searchParams.get('name') ?? 'Local Media';

      return {
        providerId: 'local-file',
        sourceId: hash,
        canonicalUrl: trimmed,
        originalInput: input,
        title: fileName,
        isLive: mode === 'webrtc-broadcast',
        aspectHint: '16:9',
        localFingerprint:
          hash.length === 64
            ? {
                fileName,
                byteLength: Number.isFinite(byteLength) ? byteLength : 0,
                mimeType: 'video/mp4',
                partialSha256Hex: hash,
                sampleBytesPerSlice: 2 * 1024 * 1024,
              }
            : undefined,
        extra: { mode, fileName },
      };
    } catch {
      return null;
    }
  }

  return null;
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

interface CapturableVideoElement extends HTMLVideoElement {
  captureStream?: (fps?: number) => MediaStream;
  mozCaptureStream?: (fps?: number) => MediaStream;
}

export const localFileProvider: MediaProviderPlugin = {
  id: 'local-file',
  name: 'Local & Tab Share',
  brandColor: '#F59E0B',
  domains: [],
  iconSvgPath:
    'M4 5a2 2 0 0 1 2-2h5l2 2h5a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5zm6 4.5v5l4.5-2.5L10 9.5z',
  iconViewBox: '0 0 24 24',
  enabledByDefault: true,
  capabilities: LOCAL_BASE_CAPABILITIES,
  match: matchLocalInput,

  async mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv,
  ): Promise<MediaProviderInstance> {
    const mode = mediaRef.extra?.mode ?? (mediaRef.isLive ? 'display-media' : 'hash-match');
    const isLiveStreamMode =
      mode === 'display-media' ||
      Boolean(env.remoteMediaStream) ||
      (mode === 'webrtc-broadcast' && !env.localFile);

    const listeners = new Set<(event: ProviderEvent) => void>();
    const pendingStreamEvents: ProviderEvent[] = [];
    let hasHadSubscriber = false;
    const emit = (event: ProviderEvent): void => {
      if (!hasHadSubscriber && listeners.size === 0 && event.type === 'localStreamReady') {
        pendingStreamEvents.length = 0;
        pendingStreamEvents.push(event);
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

    const video = document.createElement('video') as CapturableVideoElement;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.preload = 'auto';
    video.controls = env.nativeControlsPassthrough;
    video.style.width = '100%';
    video.style.height = '100%';
    video.style.display = 'block';
    video.style.objectFit = env.aspectFitMode === 'fill' ? 'cover' : 'contain';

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
    let objectUrl: string | null = null;
    let capturedStream: MediaStream | null = null;
    let broadcastConfig: WebRtcBroadcastConfig = {
      ...DEFAULT_BROADCAST_CONFIG,
      ...(env.broadcastConfig ?? {}),
    };

    let volume = Math.max(0, Math.min(1, env.initialVolume));
    let duckMultiplier = 1;
    let muted = env.initialMuted;
    let audioOnlyMode = env.audioOnlyMode;

    let subtitleTracks: readonly SubtitleTrackData[] = env.sharedSubtitles ?? [];
    let activeSubtitleId: string | null = env.activeSubtitleId ?? null;
    let subtitleStyle: SubtitleStylePrefs = env.subtitleStyle ?? DEFAULT_SUBTITLE_STYLE;
    let lastRenderedSubKey = '';

    const capabilities: ProviderCapabilities = {
      ...LOCAL_BASE_CAPABILITIES,
      isLive: isLiveStreamMode,
      canSeek: !isLiveStreamMode,
      canSetPlaybackRate: !isLiveStreamMode,
    };

    let state: ProviderPlaybackState = {
      status: 'idle',
      currentTime: mediaRef.startSeconds ?? 0,
      duration: null,
      playbackRate: 1,
      volume,
      muted,
      bufferedAheadSeconds: 0,
      isLive: isLiveStreamMode,
      activeQualityId: 'source',
      autoplayBlocked: false,
    };

    const updateState = (patch: Partial<ProviderPlaybackState>): void => {
      state = { ...state, ...patch };
      emit({ type: 'stateChange', state });
    };

    const applyAudio = (): void => {
      // Avoid audio feedback loop when Host is previewing their own live screen capture
      const isSelfDisplayCapture =
        mode === 'display-media' && capturedStream !== null && !env.remoteMediaStream;
      video.muted = isSelfDisplayCapture ? true : muted;
      video.volume = Math.max(0, Math.min(1, volume * duckMultiplier));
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
      const key = `${activeTrack.id}:${subtitleStyle.fontSizePx}:${subtitleStyle.bottomOffsetPct}:${cues.map((c) => c.id).join(',')}`;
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
        subtitleOverlay.appendChild(lineBox);
      }
    };

    const emitCapturedLocalFileStream = (): void => {
      if (mode !== 'webrtc-broadcast') return;
      const captureFn = video.captureStream ?? video.mozCaptureStream;
      if (typeof captureFn !== 'function') return;
      try {
        capturedStream = captureFn.call(video, broadcastConfig.maxFps);
        emit({ type: 'localStreamReady', stream: capturedStream });
      } catch {
        // captureStream may throw until metadata is loaded
      }
    };

    const attachLocalFileInternal = async (file: File): Promise<LocalFileFingerprint> => {
      const fingerprint = await computeFileFingerprint(file);

      if (mediaRef.localFingerprint && mediaRef.localFingerprint.partialSha256Hex) {
        const matches = await verifyFileFingerprint(file, mediaRef.localFingerprint);
        if (!matches) {
          const msg = `Selected file "${file.name}" does not match the room's SHA-256 fingerprint.`;
          updateState({ status: 'error', errorCode: 'hash_mismatch', errorMessage: msg });
          emit({ type: 'error', code: 'hash_mismatch', message: msg, recoverable: true });
          return fingerprint;
        }
      }

      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
      objectUrl = URL.createObjectURL(file);
      video.srcObject = null;
      video.src = objectUrl;
      video.load();
      updateState({ status: 'loading', errorCode: undefined, errorMessage: undefined });
      return fingerprint;
    };

    const startDisplayMediaCapture = async (): Promise<void> => {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        const msg = 'Screen/Tab capture (getDisplayMedia) is not supported in this browser.';
        updateState({ status: 'error', errorCode: 'display_media_unsupported', errorMessage: msg });
        emit({
          type: 'error',
          code: 'display_media_unsupported',
          message: msg,
          recoverable: false,
        });
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: broadcastConfig.maxWidth, max: broadcastConfig.maxWidth },
            height: { ideal: broadcastConfig.maxHeight, max: broadcastConfig.maxHeight },
            frameRate: { ideal: broadcastConfig.maxFps, max: broadcastConfig.maxFps },
          },
          audio: broadcastConfig.includeAudio,
        });

        if (destroyed) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        capturedStream = stream;
        video.src = '';
        video.srcObject = stream;
        applyAudio();
        await video.play().catch(() => {});

        const [videoTrack] = stream.getVideoTracks();
        if (videoTrack) {
          videoTrack.addEventListener(
            'ended',
            () => {
              if (!destroyed) {
                updateState({ status: 'ended' });
                emit({ type: 'ended' });
              }
            },
            { once: true },
          );
        }

        updateState({ status: 'playing', isLive: true, duration: null });
        emit({ type: 'ready', duration: null });
        emit({ type: 'localStreamReady', stream });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Screen capture was cancelled or denied.';
        updateState({ status: 'error', errorCode: 'display_media_denied', errorMessage: msg });
        emit({ type: 'error', code: 'display_media_denied', message: msg, recoverable: true });
      }
    };

    const attachRemoteStreamInternal = (stream: MediaStream | null): void => {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      video.removeAttribute('src');
      video.srcObject = stream;
      applyAudio();
      if (stream) {
        updateState({ status: 'ready', isLive: true, duration: null });
        emit({ type: 'ready', duration: null });
      } else {
        updateState({ status: 'idle' });
      }
    };

    const onLoadedMetadata = (): void => {
      if (destroyed) return;
      const isLive = !Number.isFinite(video.duration) || video.duration === Infinity;
      const duration = isLive ? null : video.duration;
      applyAudio();
      env.onAttachVideoElement?.(video);
      env.onAmbientCanvasSource?.(video);
      updateState({ status: 'ready', duration, isLive });
      emit({ type: 'ready', duration });
      if (mode === 'webrtc-broadcast' && !capturedStream) {
        emitCapturedLocalFileStream();
      }
    };

    const onPlay = (): void => {
      if (destroyed) return;
      emit({ type: 'buffering', isBuffering: false });
      updateState({ status: 'playing', autoplayBlocked: false });
      if (mode === 'webrtc-broadcast' && !capturedStream) {
        emitCapturedLocalFileStream();
      }
    };

    const onPause = (): void => {
      if (destroyed || video.ended) return;
      updateState({ status: 'paused' });
    };

    const onWaiting = (): void => {
      if (destroyed) return;
      emit({ type: 'buffering', isBuffering: true });
      updateState({ status: 'buffering' });
    };

    const onEnded = (): void => {
      if (destroyed) return;
      updateState({ status: 'ended' });
      emit({ type: 'ended' });
    };

    const onTimeUpdate = (): void => {
      if (destroyed) return;
      const bufferedAheadSeconds = getBufferedAhead(video);
      state = { ...state, currentTime: video.currentTime, bufferedAheadSeconds };
      renderSubtitles();
      emit({ type: 'timeUpdate', currentTime: video.currentTime, bufferedAheadSeconds });
    };

    const onRateChange = (): void => {
      if (destroyed) return;
      updateState({ playbackRate: video.playbackRate });
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('ratechange', onRateChange);

    // Initialize according to mount environment
    if (env.remoteMediaStream) {
      attachRemoteStreamInternal(env.remoteMediaStream);
    } else if (env.localFile) {
      await attachLocalFileInternal(env.localFile);
    } else if (mode === 'display-media' && env.broadcastConfig?.sourceKind === 'display-media') {
      await startDisplayMediaCapture();
    }

    video.style.opacity = audioOnlyMode ? '0' : '1';

    return {
      providerId: 'local-file',
      mediaRef,
      capabilities,

      async play(): Promise<void> {
        applyAudio();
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
              reason: 'Browser blocked autoplay until user gesture.',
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
        if (state.isLive || !Number.isFinite(seconds)) return;
        const clamped = Math.max(0, seconds);
        video.currentTime = clamped;
        renderSubtitles();
        updateState({ currentTime: clamped });
      },

      async setPlaybackRate(rate: number): Promise<void> {
        if (state.isLive || !Number.isFinite(rate)) return;
        const clamped = Math.max(0.25, Math.min(4, rate));
        video.playbackRate = clamped;
        updateState({ playbackRate: clamped });
      },

      setVolume(nextVolume: number): void {
        volume = Math.max(0, Math.min(1, nextVolume));
        applyAudio();
        updateState({ volume });
      },

      setMuted(nextMuted: boolean): void {
        muted = nextMuted;
        applyAudio();
        updateState({ muted });
      },

      setDuckingMultiplier(multiplier: number): void {
        duckMultiplier = Math.max(0, Math.min(1, multiplier));
        applyAudio();
      },

      setNativeControlsPassthrough(enabled: boolean): void {
        video.controls = enabled;
      },

      setAspectFitMode(fitMode: AspectFitMode): void {
        video.style.objectFit = fitMode === 'fill' ? 'cover' : 'contain';
      },

      setAudioOnlyMode(enabled: boolean): void {
        audioOnlyMode = enabled;
        video.style.opacity = audioOnlyMode ? '0' : '1';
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

      attachLocalFile: attachLocalFileInternal,
      attachRemoteStream: attachRemoteStreamInternal,

      async updateBroadcastConfig(patch: Partial<WebRtcBroadcastConfig>): Promise<void> {
        broadcastConfig = { ...broadcastConfig, ...patch };
        if (capturedStream) {
          const [videoTrack] = capturedStream.getVideoTracks();
          if (videoTrack && typeof videoTrack.applyConstraints === 'function') {
            await videoTrack
              .applyConstraints({
                width: { ideal: broadcastConfig.maxWidth, max: broadcastConfig.maxWidth },
                height: { ideal: broadcastConfig.maxHeight, max: broadcastConfig.maxHeight },
                frameRate: { ideal: broadcastConfig.maxFps, max: broadcastConfig.maxFps },
              })
              .catch(() => {});
          }
          emit({ type: 'localStreamReady', stream: capturedStream });
        }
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
        return [
          {
            id: 'source',
            label: isLiveStreamMode
              ? `P2P ${broadcastConfig.maxHeight}p${broadcastConfig.maxFps}`
              : 'Original File',
            height: video.videoHeight || broadcastConfig.maxHeight,
            width: video.videoWidth || broadcastConfig.maxWidth,
            fps: isLiveStreamMode ? broadcastConfig.maxFps : undefined,
            bitrateKbps: isLiveStreamMode ? broadcastConfig.maxBitrateKbps : undefined,
            isAuto: true,
          },
        ];
      },

      async setQuality(_id: string): Promise<void> {
        // Controlled via updateBroadcastConfig for WebRTC streams or native source for local files
      },

      getTelemetry(): ProviderTelemetry {
        const quality =
          typeof video.getVideoPlaybackQuality === 'function'
            ? video.getVideoPlaybackQuality()
            : null;
        const activeVideoTrack = (video.srcObject as MediaStream | null)?.getVideoTracks()?.[0];
        const trackSettings = activeVideoTrack?.getSettings?.();
        const width = video.videoWidth || trackSettings?.width;
        const height = video.videoHeight || trackSettings?.height;
        const fps = trackSettings?.frameRate ? Math.round(trackSettings.frameRate) : undefined;

        return {
          resolution: width && height ? `${width}x${height}` : undefined,
          fps,
          bitrateKbps: isLiveStreamMode ? broadcastConfig.maxBitrateKbps : undefined,
          bufferedAheadSeconds: getBufferedAhead(video),
          droppedFrames: quality ? quality.droppedVideoFrames : undefined,
          totalFrames: quality ? quality.totalVideoFrames : undefined,
          sourceLabel:
            mode === 'display-media'
              ? 'Host Tab Capture (WebRTC)'
              : env.remoteMediaStream
                ? 'Host P2P Stream'
                : 'Local Hash-Match',
        };
      },

      getState(): ProviderPlaybackState {
        return state;
      },

      onEvent(cb: (event: ProviderEvent) => void): () => void {
        const isFirstSubscriber = !hasHadSubscriber;
        hasHadSubscriber = true;
        listeners.add(cb);
        if (isFirstSubscriber) {
          if (pendingStreamEvents.length > 0) {
            const drained = pendingStreamEvents.splice(0, pendingStreamEvents.length);
            for (const ev of drained) {
              cb(ev);
            }
          } else if (capturedStream) {
            cb({ type: 'localStreamReady', stream: capturedStream });
          }
        }
        return () => {
          listeners.delete(cb);
        };
      },

      destroy(): void {
        if (destroyed) return;
        destroyed = true;
        pendingStreamEvents.length = 0;
        video.removeEventListener('loadedmetadata', onLoadedMetadata);
        video.removeEventListener('play', onPlay);
        video.removeEventListener('pause', onPause);
        video.removeEventListener('waiting', onWaiting);
        video.removeEventListener('ended', onEnded);
        video.removeEventListener('timeupdate', onTimeUpdate);
        video.removeEventListener('ratechange', onRateChange);

        env.onAttachVideoElement?.(null);
        env.onAmbientCanvasSource?.(null);

        if (capturedStream) {
          for (const track of capturedStream.getTracks()) {
            track.stop();
          }
          capturedStream = null;
        }
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
        }
        video.pause();
        video.srcObject = null;
        video.removeAttribute('src');
        video.load();
        listeners.clear();
        container.replaceChildren();
      },
    };
  },
};
