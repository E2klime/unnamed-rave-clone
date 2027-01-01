import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isAudioUnlocked,
  onAudioUnlockChange,
  unlockInUserGesture,
} from '../platform/audio-unlocker';
import type {
  NetworkSaveDataInfo,
  PlatformBridge,
} from '../platform/types';
import {
  applyBroadcastConfigToRtpSender,
  computeFileFingerprint,
  createLocalFileMediaRef,
  createTabShareMediaRef,
  verifyFileFingerprint,
} from '../providers/local-file';
import { defaultProviderRegistry } from '../providers/registry';
import type {
  AudioTrackOption,
  MediaProviderInstance,
  ParsedMediaRef,
  ProviderMountEnv,
  ProviderPlaybackState,
  ProviderTelemetry,
  QualityLevel,
  ResolutionCap,
  WebRtcBroadcastConfig,
} from '../providers/types';
import type {
  RoomSessionController,
  RoomSessionViewModel,
} from '../sync/types';
import { PROVIDER_BRAND_TOKENS } from '../theme/tokens';
import type { TransportBus } from '../transport/types';
import type { StageMediaController } from '../ui/types';
import type { VoiceEngine } from '../voice/types';
import { usePreferencesStore } from './preferences-store';

export interface PendingLocalFileLaunch {
  readonly file: File;
  readonly mode: 'hash-match' | 'webrtc-broadcast';
  readonly hashHex?: string;
}

export interface UseStageMediaParams {
  readonly bridge: PlatformBridge;
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly transport: TransportBus;
  readonly voiceEngine: VoiceEngine;
  readonly pendingLocalFile?: PendingLocalFileLaunch | null;
  readonly onConsumePendingLocalFile?: () => void;
  readonly pendingTabCapture?: boolean;
  readonly onConsumePendingTabCapture?: () => void;
}

const IDLE_PLAYBACK_STATE: ProviderPlaybackState = {
  status: 'idle',
  currentTime: 0,
  duration: null,
  playbackRate: 1,
  volume: 0.85,
  muted: false,
  bufferedAheadSeconds: 0,
  isLive: false,
  activeQualityId: 'auto',
  autoplayBlocked: false,
};

const DEFAULT_BROADCAST_CONFIG: WebRtcBroadcastConfig = {
  sourceKind: 'display-media',
  maxWidth: 1920,
  maxHeight: 1080,
  maxFps: 30,
  maxBitrateKbps: 4500,
  includeAudio: true,
};

function getMediaMountKey(media: ParsedMediaRef | null): string {
  if (!media) return '';
  return `${media.providerId}:${media.sourceId}:${media.canonicalUrl}:${media.extra?.mode ?? ''}`;
}

function resolveEffectiveResolutionCap(
  preferredCap: ResolutionCap,
  autoCellularDataSaver: boolean,
  networkInfo: NetworkSaveDataInfo
): ResolutionCap {
  if (!autoCellularDataSaver || preferredCap !== 'auto') {
    return preferredCap;
  }
  if (networkInfo.effectiveType === 'slow-2g' || networkInfo.effectiveType === '2g') {
    return '360p';
  }
  if (networkInfo.saveData || networkInfo.isMeteredLikely) {
    return '480p';
  }
  return 'auto';
}

export function useStageMedia({
  bridge,
  session,
  viewModel,
  transport,
  voiceEngine,
  pendingLocalFile,
  onConsumePendingLocalFile,
  pendingTabCapture,
  onConsumePendingTabCapture,
}: UseStageMediaParams): StageMediaController {
  // Reactive device preferences pushed live without remounting the provider
  const volume = usePreferencesStore((s) => s.volume);
  const muted = usePreferencesStore((s) => s.muted);
  const subtitleStyle = usePreferencesStore((s) => s.subtitleStyle);
  const dialogueNormalizerEnabled = usePreferencesStore((s) => s.dialogueNormalizerEnabled);
  const audioOnlyMode = usePreferencesStore((s) => s.audioOnlyMode);
  const maxResolutionCap = usePreferencesStore((s) => s.maxResolutionCap);
  const autoCellularDataSaver = usePreferencesStore((s) => s.autoCellularDataSaver);
  const nativeControlsPassthrough = usePreferencesStore((s) => s.nativeControlsPassthrough);
  const aspectFitMode = usePreferencesStore((s) => s.aspectFitMode);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const [providerInstance, setProviderInstance] = useState<MediaProviderInstance | null>(null);
  const [playbackState, setPlaybackState] = useState<ProviderPlaybackState>(IDLE_PLAYBACK_STATE);
  const [telemetry, setTelemetry] = useState<ProviderTelemetry | null>(null);
  const [qualityLevels, setQualityLevels] = useState<readonly QualityLevel[]>([]);
  const [audioTracks, setAudioTracks] = useState<readonly AudioTrackOption[]>([]);
  const [ambientVideoElement, setAmbientVideoElement] = useState<HTMLVideoElement | null>(null);
  const [needsAudioUnlock, setNeedsAudioUnlock] = useState(false);
  const [embedBlocked, setEmbedBlocked] = useState<StageMediaController['embedBlocked']>(null);
  const [localFileStatus, setLocalFileStatus] = useState<StageMediaController['localFileStatus']>({
    state: 'idle',
  });
  const [broadcastState, setBroadcastState] = useState<StageMediaController['broadcastState']>({
    active: false,
    config: DEFAULT_BROADCAST_CONFIG,
  });
  const [networkInfo, setNetworkInfo] = useState<NetworkSaveDataInfo>(() =>
    bridge.getNetworkInfo()
  );

  // Mutable refs for event handlers and non-remounting callbacks
  const instanceRef = useRef<MediaProviderInstance | null>(null);
  const viewModelRef = useRef<RoomSessionViewModel>(viewModel);
  viewModelRef.current = viewModel;

  const localFilesByHashRef = useRef<Map<string, File>>(new Map());
  const remoteMediaStreamRef = useRef<MediaStream | null>(null);
  const activeBroadcastStreamRef = useRef<MediaStream | null>(null);
  const broadcastConfigRef = useRef<WebRtcBroadcastConfig>(DEFAULT_BROADCAST_CONFIG);
  const localBroadcastInitiatorRef = useRef<boolean>(false);

  const mountContainerRef = useCallback((el: HTMLDivElement | null) => {
    setContainerEl(el);
  }, []);

  const snapshot = viewModel.snapshot;
  const activeMedia = snapshot?.playback.media ?? null;
  const mediaMountKey = useMemo(() => getMediaMountKey(activeMedia), [activeMedia]);
  const sharedSubtitles = snapshot?.sharedSubtitles ?? [];
  const activeSubtitleId = snapshot?.activeSubtitleId ?? null;
  const roomPlaybackStatus = snapshot?.playback.status ?? 'idle';

  const effectiveResolutionCap = useMemo(
    () => resolveEffectiveResolutionCap(maxResolutionCap, autoCellularDataSaver, networkInfo),
    [maxResolutionCap, autoCellularDataSaver, networkInfo]
  );

  // Synchronously seed pending launch file / tab-capture flags before mount effects execute
  if (pendingLocalFile?.hashHex && !localFilesByHashRef.current.has(pendingLocalFile.hashHex)) {
    localFilesByHashRef.current.set(pendingLocalFile.hashHex, pendingLocalFile.file);
    if (pendingLocalFile.mode === 'webrtc-broadcast') {
      localBroadcastInitiatorRef.current = true;
    }
  }
  if (pendingTabCapture) {
    localBroadcastInitiatorRef.current = true;
  }

  // Subscribe to PlatformBridge network save-data changes
  useEffect(() => {
    setNetworkInfo(bridge.getNetworkInfo());
    return bridge.onNetworkInfoChange(setNetworkInfo);
  }, [bridge]);

  // Seed pending local file from LaunchConsole into hash map before mount
  useEffect(() => {
    if (!pendingLocalFile) return;
    if (pendingLocalFile.hashHex) {
      localFilesByHashRef.current.set(pendingLocalFile.hashHex, pendingLocalFile.file);
    }
    if (pendingLocalFile.mode === 'webrtc-broadcast') {
      localBroadcastInitiatorRef.current = true;
      const nextCfg: WebRtcBroadcastConfig = {
        ...broadcastConfigRef.current,
        sourceKind: 'local-file',
      };
      broadcastConfigRef.current = nextCfg;
      setBroadcastState((prev) => ({ ...prev, config: nextCfg }));
    }
    onConsumePendingLocalFile?.();
  }, [pendingLocalFile, onConsumePendingLocalFile]);

  // Seed pending tab capture flag from LaunchConsole before mount
  useEffect(() => {
    if (!pendingTabCapture) return;
    localBroadcastInitiatorRef.current = true;
    const nextCfg: WebRtcBroadcastConfig = {
      ...broadcastConfigRef.current,
      sourceKind: 'display-media',
    };
    broadcastConfigRef.current = nextCfg;
    setBroadcastState((prev) => ({ ...prev, config: nextCfg }));
    onConsumePendingTabCapture?.();
  }, [pendingTabCapture, onConsumePendingTabCapture]);

  // Helper: apply live encoding params to all WebRTC peer video senders
  const applyBroadcastEncodingToAllPeers = useCallback(
    async (config: WebRtcBroadcastConfig) => {
      const peers = transport.getPeerConnections();
      const tasks: Promise<void>[] = [];
      for (const pc of peers.values()) {
        for (const sender of pc.getSenders()) {
          if (sender.track && sender.track.kind === 'video') {
            tasks.push(applyBroadcastConfigToRtpSender(sender, config));
          }
        }
      }
      if (tasks.length > 0) {
        await Promise.allSettled(tasks);
      }
    },
    [transport]
  );

  // Subscribe to incoming remote WebRTC broadcast video streams (Mode B viewer)
  useEffect(() => {
    const unsubRemote = transport.onRemoteMediaStream((_peerId, stream, kind) => {
      if (kind !== 'media') return;
      remoteMediaStreamRef.current = stream;
      const currentInstance = instanceRef.current;
      if (currentInstance?.attachRemoteStream) {
        currentInstance.attachRemoteStream(stream);
      }
    });

    // When a new peer joins while Host is broadcasting, apply configured bitrate/fps params
    const unsubPeerJoin = transport.onPeerJoin(() => {
      if (!activeBroadcastStreamRef.current) return;
      window.setTimeout(() => {
        if (activeBroadcastStreamRef.current) {
          void applyBroadcastEncodingToAllPeers(broadcastConfigRef.current);
        }
      }, 600);
    });

    return () => {
      unsubRemote();
      unsubPeerJoin();
    };
  }, [transport, applyBroadcastEncodingToAllPeers]);

  // Subscribe to VoiceEngine auto-ducking multiplier -> active provider (GainNode or iframe volume)
  useEffect(() => {
    const currentFactor = voiceEngine.getState().currentDuckMultiplier;
    instanceRef.current?.setDuckingMultiplier?.(currentFactor);
    return voiceEngine.onDuckMultiplierChange((factor) => {
      instanceRef.current?.setDuckingMultiplier?.(factor);
    });
  }, [voiceEngine]);

  // Subscribe to global single-gesture audio unlock state
  useEffect(() => {
    return onAudioUnlockChange((unlocked) => {
      if (unlocked) {
        setNeedsAudioUnlock(false);
      }
    });
  }, []);

  // Mount / unmount active MediaProviderInstance whenever mediaMountKey or container changes
  useEffect(() => {
    setEmbedBlocked(null);

    if (!containerEl || !activeMedia) {
      session.bindMediaPlayer(null);
      if (instanceRef.current) {
        instanceRef.current.destroy();
        instanceRef.current = null;
      }
      if (!activeMedia) {
        remoteMediaStreamRef.current = null;
      }
      setProviderInstance(null);
      setPlaybackState(IDLE_PLAYBACK_STATE);
      setTelemetry(null);
      setQualityLevels([]);
      setAudioTracks([]);
      setAmbientVideoElement(null);
      setLocalFileStatus({ state: 'idle' });
      return;
    }

    const plugin = defaultProviderRegistry.getById(activeMedia.providerId);
    if (!plugin) {
      session.bindMediaPlayer(null);
      setProviderInstance(null);
      setPlaybackState({
        ...IDLE_PLAYBACK_STATE,
        status: 'error',
        errorCode: 'provider_not_found',
      });
      return;
    }

    let cancelled = false;
    let mountedInstance: MediaProviderInstance | null = null;
    let unsubEvents: (() => void) | null = null;

    const prefs = usePreferencesStore.getState();
    const viewport = bridge.getViewportMetrics();
    const isMobile =
      viewport.width < 960 ||
      bridge.kind === 'telegram' ||
      (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent));

    // Resolve local file or remote stream for local-file provider
    const localMode = activeMedia.extra?.mode;
    const expectedHash = activeMedia.localFingerprint?.partialSha256Hex;
    const matchedLocalFile = expectedHash
      ? localFilesByHashRef.current.get(expectedHash)
      : undefined;

    if (activeMedia.providerId === 'local-file' && localMode === 'hash-match') {
      if (matchedLocalFile && activeMedia.localFingerprint) {
        setLocalFileStatus({
          state: 'matched',
          selectedFileName: matchedLocalFile.name,
          fingerprint: activeMedia.localFingerprint,
        });
      } else {
        setLocalFileStatus({ state: 'idle' });
      }
    } else {
      setLocalFileStatus({ state: 'idle' });
    }

    const shouldInitiateDisplayCapture =
      activeMedia.providerId === 'local-file' &&
      localMode === 'display-media' &&
      localBroadcastInitiatorRef.current;

    const isRemoteViewerBroadcast =
      activeMedia.providerId === 'local-file' &&
      (localMode === 'display-media' || localMode === 'webrtc-broadcast') &&
      !localBroadcastInitiatorRef.current &&
      !matchedLocalFile;

    const mountEnv: ProviderMountEnv = {
      isMobile,
      isTelegramMiniApp: bridge.kind === 'telegram',
      initialVolume: prefs.volume,
      initialMuted: prefs.muted,
      aspectFitMode: prefs.aspectFitMode,
      nativeControlsPassthrough: prefs.nativeControlsPassthrough,
      maxResolutionCap: resolveEffectiveResolutionCap(
        prefs.maxResolutionCap,
        prefs.autoCellularDataSaver,
        bridge.getNetworkInfo()
      ),
      audioOnlyMode: prefs.audioOnlyMode,
      dialogueNormalizerEnabled: prefs.dialogueNormalizerEnabled,
      localFile: matchedLocalFile,
      remoteMediaStream: isRemoteViewerBroadcast
        ? (remoteMediaStreamRef.current ?? undefined)
        : undefined,
      broadcastConfig: shouldInitiateDisplayCapture
        ? { ...broadcastConfigRef.current, sourceKind: 'display-media' }
        : localMode === 'webrtc-broadcast' && matchedLocalFile
          ? { ...broadcastConfigRef.current, sourceKind: 'local-file' }
          : undefined,
      sharedSubtitles: viewModelRef.current.snapshot?.sharedSubtitles ?? [],
      activeSubtitleId: viewModelRef.current.snapshot?.activeSubtitleId ?? null,
      subtitleStyle: prefs.subtitleStyle,
      onAttachVideoElement: (video) => {
        if (!cancelled) {
          setAmbientVideoElement(video);
        }
      },
      onAmbientCanvasSource: (video) => {
        if (!cancelled) {
          setAmbientVideoElement(video);
        }
      },
    };

    const mountMedia = async (): Promise<void> => {
      try {
        const instance = await plugin.mount(containerEl, activeMedia, mountEnv);
        if (cancelled) {
          instance.destroy();
          return;
        }

        mountedInstance = instance;
        instanceRef.current = instance;
        setProviderInstance(instance);
        setPlaybackState(instance.getState());
        setQualityLevels(instance.getQualityLevels());
        setAudioTracks(instance.getAudioTracks?.() ?? []);
        setAmbientVideoElement(instance.getVideoElement?.() ?? null);

        // Apply current auto-ducking multiplier immediately
        instance.setDuckingMultiplier?.(voiceEngine.getState().currentDuckMultiplier);

        // On mobile WebViews joining an already-playing room, require single-gesture audio unlock
        if (
          isMobile &&
          !isAudioUnlocked() &&
          viewModelRef.current.snapshot?.playback.status === 'playing'
        ) {
          setNeedsAudioUnlock(true);
        }

        // Subscribe to provider events before binding into session
        unsubEvents = instance.onEvent((event) => {
          if (cancelled) return;

          switch (event.type) {
            case 'ready': {
              const nextState = instance.getState();
              setPlaybackState(nextState);
              setQualityLevels(instance.getQualityLevels());
              setAudioTracks(instance.getAudioTracks?.() ?? []);
              setAmbientVideoElement(instance.getVideoElement?.() ?? null);
              session.reportLocalPlaybackState(nextState);
              break;
            }
            case 'stateChange': {
              setPlaybackState(event.state);
              session.reportLocalPlaybackState(event.state);
              if (event.state.autoplayBlocked) {
                setNeedsAudioUnlock(true);
              } else if (event.state.status === 'playing' && isAudioUnlocked()) {
                setNeedsAudioUnlock(false);
              }
              break;
            }
            case 'timeUpdate': {
              const nextState = instance.getState();
              setPlaybackState(nextState);
              session.reportLocalPlaybackState(nextState);
              break;
            }
            case 'buffering': {
              const nextState = instance.getState();
              setPlaybackState(nextState);
              session.reportLocalPlaybackState(nextState);
              break;
            }
            case 'ended': {
              const nextState = instance.getState();
              setPlaybackState(nextState);
              session.reportLocalPlaybackState(nextState);

              const vm = viewModelRef.current;
              if (activeBroadcastStreamRef.current) {
                activeBroadcastStreamRef.current = null;
                localBroadcastInitiatorRef.current = false;
                setBroadcastState((prev) => ({ ...prev, active: false }));
                void transport.setLocalMediaStream(null);
              } else if (vm.isHost && vm.snapshot && vm.snapshot.queue.length > 0) {
                void session.dispatchAction({ type: 'queueAdvance' });
              }
              break;
            }
            case 'qualitiesChanged': {
              setQualityLevels(event.levels);
              setPlaybackState(instance.getState());
              break;
            }
            case 'audioTracksChanged': {
              setAudioTracks(event.tracks);
              setPlaybackState(instance.getState());
              break;
            }
            case 'autoplayBlocked': {
              setNeedsAudioUnlock(true);
              setPlaybackState(instance.getState());
              break;
            }
            case 'embedBlocked': {
              setEmbedBlocked({
                code: event.code,
                message: event.message,
                suggestTabCapture: event.suggestTabCapture,
              });
              break;
            }
            case 'userInteraction': {
              const vm = viewModelRef.current;
              const canControl =
                vm.localRole === 'host' ||
                vm.localRole === 'co-host' ||
                Boolean(vm.snapshot?.governance.viewersCanControlPlayback);
              if (!canControl) break;

              if (event.action === 'play') {
                void session.dispatchAction({
                  type: 'play',
                  positionSeconds: event.timeSeconds,
                });
              } else if (event.action === 'pause') {
                void session.dispatchAction({
                  type: 'pause',
                  positionSeconds: event.timeSeconds,
                });
              } else if (event.action === 'seek') {
                void session.dispatchAction({
                  type: 'seek',
                  positionSeconds: event.timeSeconds,
                });
              }
              break;
            }
            case 'localStreamReady': {
              activeBroadcastStreamRef.current = event.stream;
              setBroadcastState({
                active: true,
                config: broadcastConfigRef.current,
              });
              void transport.setLocalMediaStream(event.stream).then(() => {
                void applyBroadcastEncodingToAllPeers(broadcastConfigRef.current);
              });
              break;
            }
            case 'error': {
              setPlaybackState(instance.getState());
              if (event.code === 'hash_mismatch') {
                setLocalFileStatus((prev) => ({
                  ...prev,
                  state: 'mismatch',
                }));
              } else if (
                event.code === 'display_media_denied' ||
                event.code === 'display_media_unsupported'
              ) {
                localBroadcastInitiatorRef.current = false;
                setBroadcastState((prev) => ({ ...prev, active: false }));
              }
              break;
            }
          }
        });

        // Bind MediaProviderInstance (including capabilities for PLL canSeek / canSetPlaybackRate)
        session.bindMediaPlayer(instance);
      } catch (err) {
        if (!cancelled) {
          setPlaybackState({
            ...IDLE_PLAYBACK_STATE,
            status: 'error',
            errorCode: 'mount_failed',
            errorMessage: err instanceof Error ? err.message : undefined,
          });
        }
      }
    };

    void mountMedia();

    return () => {
      cancelled = true;
      unsubEvents?.();
      unsubEvents = null;
      session.bindMediaPlayer(null);
      if (mountedInstance) {
        mountedInstance.destroy();
        mountedInstance = null;
      }
      if (instanceRef.current) {
        instanceRef.current = null;
      }
      if (activeBroadcastStreamRef.current) {
        for (const track of activeBroadcastStreamRef.current.getTracks()) {
          track.stop();
        }
        activeBroadcastStreamRef.current = null;
        localBroadcastInitiatorRef.current = false;
        setBroadcastState((prev) => ({ ...prev, active: false }));
        void transport.setLocalMediaStream(null);
      }
      setProviderInstance(null);
      setAmbientVideoElement(null);
      setTelemetry(null);
      setQualityLevels([]);
      setAudioTracks([]);
    };
    // Intentionally depend ONLY on containerEl + mediaMountKey so preference changes never remount!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerEl, mediaMountKey, bridge, session, transport, voiceEngine]);

  // --- Live preference updates WITHOUT remounting ---

  useEffect(() => {
    providerInstance?.setVolume(volume);
  }, [providerInstance, volume]);

  useEffect(() => {
    providerInstance?.setMuted(muted);
  }, [providerInstance, muted]);

  useEffect(() => {
    providerInstance?.setSubtitles?.(sharedSubtitles, activeSubtitleId, subtitleStyle);
  }, [providerInstance, sharedSubtitles, activeSubtitleId, subtitleStyle]);

  useEffect(() => {
    providerInstance?.setDialogueNormalizer?.(dialogueNormalizerEnabled);
  }, [providerInstance, dialogueNormalizerEnabled]);

  useEffect(() => {
    providerInstance?.setAudioOnlyMode?.(audioOnlyMode);
  }, [providerInstance, audioOnlyMode]);

  useEffect(() => {
    providerInstance?.setMaxResolutionCap?.(effectiveResolutionCap);
  }, [providerInstance, effectiveResolutionCap]);

  useEffect(() => {
    providerInstance?.setNativeControlsPassthrough?.(nativeControlsPassthrough);
  }, [providerInstance, nativeControlsPassthrough]);

  useEffect(() => {
    providerInstance?.setAspectFitMode?.(aspectFitMode);
  }, [providerInstance, aspectFitMode]);

  // --- Real telemetry polling (1000 ms) ---
  useEffect(() => {
    if (!providerInstance) {
      setTelemetry(null);
      return;
    }

    const sample = () => {
      try {
        setTelemetry(providerInstance.getTelemetry());
      } catch {
        // Ignore transient player teardown reads
      }
    };

    sample();
    const timer = window.setInterval(sample, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [providerInstance]);

  // --- WakeLock during active playback ---
  const isActivelyPlaying =
    Boolean(activeMedia) &&
    (playbackState.status === 'playing' || roomPlaybackStatus === 'playing');

  useEffect(() => {
    void bridge.setWakeLock(isActivelyPlaying);
    return () => {
      void bridge.setWakeLock(false);
    };
  }, [bridge, isActivelyPlaying]);

  // --- OS MediaSession metadata & hardware media controls ---
  useEffect(() => {
    if (!activeMedia) {
      bridge.updateMediaSession({
        title: '',
        playbackState: 'none',
      });
      return;
    }

    const canControl =
      viewModel.localRole === 'host' ||
      viewModel.localRole === 'co-host' ||
      Boolean(viewModel.snapshot?.governance.viewersCanControlPlayback);
    const isLive = Boolean(
      playbackState.isLive || activeMedia.isLive || providerInstance?.capabilities.isLive
    );
    const providerLabel =
      PROVIDER_BRAND_TOKENS[activeMedia.providerId]?.label ?? activeMedia.providerId;

    bridge.updateMediaSession(
      {
        title: activeMedia.title || activeMedia.canonicalUrl,
        artist: providerLabel,
        artworkUrl: activeMedia.thumbnailUrl,
        playbackState:
          playbackState.status === 'playing'
            ? 'playing'
            : playbackState.status === 'paused' || playbackState.status === 'ready'
              ? 'paused'
              : 'none',
        duration:
          !isLive && typeof playbackState.duration === 'number' && playbackState.duration > 0
            ? playbackState.duration
            : undefined,
        position: !isLive ? playbackState.currentTime : undefined,
        playbackRate: playbackState.playbackRate,
      },
      {
        onPlay: canControl
          ? () => {
              const cur = instanceRef.current?.getState().currentTime ?? playbackState.currentTime;
              void session.dispatchAction({ type: 'play', positionSeconds: cur });
            }
          : undefined,
        onPause: canControl
          ? () => {
              const cur = instanceRef.current?.getState().currentTime ?? playbackState.currentTime;
              void session.dispatchAction({ type: 'pause', positionSeconds: cur });
            }
          : undefined,
        onSeekTo:
          canControl && !isLive
            ? (seconds) => {
                void session.dispatchAction({ type: 'seek', positionSeconds: seconds });
              }
            : undefined,
        onSeekBackward:
          canControl && !isLive
            ? (offsetSeconds) => {
                const cur =
                  instanceRef.current?.getState().currentTime ?? playbackState.currentTime;
                void session.dispatchAction({
                  type: 'seek',
                  positionSeconds: Math.max(0, cur - offsetSeconds),
                });
              }
            : undefined,
        onSeekForward:
          canControl && !isLive
            ? (offsetSeconds) => {
                const cur =
                  instanceRef.current?.getState().currentTime ?? playbackState.currentTime;
                void session.dispatchAction({
                  type: 'seek',
                  positionSeconds: cur + offsetSeconds,
                });
              }
            : undefined,
        onNextTrack:
          canControl && (viewModel.snapshot?.queue.length ?? 0) > 0
            ? () => {
                void session.dispatchAction({ type: 'queueAdvance' });
              }
            : undefined,
      }
    );
  }, [
    bridge,
    session,
    activeMedia,
    providerInstance,
    playbackState.status,
    playbackState.duration,
    playbackState.playbackRate,
    playbackState.isLive,
    viewModel.localRole,
    viewModel.snapshot?.governance.viewersCanControlPlayback,
    viewModel.snapshot?.queue.length,
    // Deliberately exclude high-frequency playbackState.currentTime to avoid thrashing OS MediaSession
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ]);

  // --- Stage Action Callbacks ---

  const onUnlockAudio = useCallback((): Promise<void> => {
    const prefs = usePreferencesStore.getState();
    const targetVolume = prefs.volume > 0 ? prefs.volume : 0.85;
    // CRITICAL: Call unlockInUserGesture synchronously inside the user gesture stack
    return unlockInUserGesture({
      voiceEngine,
      mediaProvider: instanceRef.current,
      targetVolume,
      onSnapToHost: () => session.snapToHost(),
    }).then((result) => {
      if (result.unlocked || result.mediaPlaySucceeded) {
        setNeedsAudioUnlock(false);
        if (prefs.muted) {
          updatePreferences({ muted: false });
        }
      }
    });
  }, [voiceEngine, session, updatePreferences]);

  const onSelectQuality = useCallback(async (qualityId: string): Promise<void> => {
    await instanceRef.current?.setQuality(qualityId);
    if (instanceRef.current) {
      setPlaybackState(instanceRef.current.getState());
    }
  }, []);

  const onSelectAudioTrack = useCallback(async (trackId: string): Promise<void> => {
    await instanceRef.current?.setAudioTrack?.(trackId);
    if (instanceRef.current) {
      setPlaybackState(instanceRef.current.getState());
    }
  }, []);

  const onTogglePiP = useCallback(async (): Promise<void> => {
    await instanceRef.current?.requestPictureInPicture?.();
  }, []);

  const onSelectLocalFile = useCallback(
    async (
      file: File,
      mode: 'hash-match' | 'webrtc-broadcast' = 'hash-match'
    ): Promise<void> => {
      const vm = viewModelRef.current;
      const currentMedia = vm.snapshot?.playback.media ?? null;
      const isPrivileged = vm.localRole === 'host' || vm.localRole === 'co-host';

      setLocalFileStatus({ state: 'hashing', selectedFileName: file.name });

      // Mode A verification against an active room Hash-Match fingerprint
      if (
        mode === 'hash-match' &&
        currentMedia?.providerId === 'local-file' &&
        currentMedia.extra?.mode === 'hash-match' &&
        currentMedia.localFingerprint
      ) {
        const fingerprint = await computeFileFingerprint(file);
        const matches = await verifyFileFingerprint(file, currentMedia.localFingerprint);

        if (matches) {
          localFilesByHashRef.current.set(fingerprint.partialSha256Hex, file);
          setLocalFileStatus({
            state: 'matched',
            selectedFileName: file.name,
            fingerprint,
          });
          if (instanceRef.current?.attachLocalFile) {
            await instanceRef.current.attachLocalFile(file);
            await session.snapToHost();
          }
          return;
        }

        if (!isPrivileged) {
          setLocalFileStatus({
            state: 'mismatch',
            selectedFileName: file.name,
            fingerprint,
          });
          return;
        }
      }

      // Privileged user loading a brand-new local file (Mode A Hash-Match or Mode B WebRTC Broadcast)
      const mediaRef = await createLocalFileMediaRef(file, mode);
      localFilesByHashRef.current.set(mediaRef.sourceId, file);

      if (mode === 'webrtc-broadcast') {
        localBroadcastInitiatorRef.current = true;
        const nextCfg: WebRtcBroadcastConfig = {
          ...broadcastConfigRef.current,
          sourceKind: 'local-file',
        };
        broadcastConfigRef.current = nextCfg;
        setBroadcastState((prev) => ({ ...prev, config: nextCfg }));
      } else {
        localBroadcastInitiatorRef.current = false;
      }

      setLocalFileStatus({
        state: 'matched',
        selectedFileName: file.name,
        fingerprint: mediaRef.localFingerprint,
      });

      await session.dispatchAction({
        type: 'loadMedia',
        media: mediaRef,
        autoplay: true,
      });
    },
    [session]
  );

  const onStartTabCapture = useCallback(
    async (configPatch?: Partial<WebRtcBroadcastConfig>): Promise<void> => {
      const nextCfg: WebRtcBroadcastConfig = {
        ...broadcastConfigRef.current,
        ...(configPatch ?? {}),
        sourceKind: 'display-media',
      };
      broadcastConfigRef.current = nextCfg;
      localBroadcastInitiatorRef.current = true;
      setBroadcastState({ active: false, config: nextCfg });
      setEmbedBlocked(null);

      const mediaRef = createTabShareMediaRef();
      await session.dispatchAction({
        type: 'loadMedia',
        media: mediaRef,
        autoplay: true,
      });
    },
    [session]
  );

  const onUpdateBroadcastConfig = useCallback(
    async (patch: Partial<WebRtcBroadcastConfig>): Promise<void> => {
      const nextCfg: WebRtcBroadcastConfig = {
        ...broadcastConfigRef.current,
        ...patch,
      };
      broadcastConfigRef.current = nextCfg;
      setBroadcastState((prev) => ({ ...prev, config: nextCfg }));

      await instanceRef.current?.updateBroadcastConfig?.(nextCfg);
      await applyBroadcastEncodingToAllPeers(nextCfg);
    },
    [applyBroadcastEncodingToAllPeers]
  );

  const onStopBroadcast = useCallback(async (): Promise<void> => {
    localBroadcastInitiatorRef.current = false;
    if (activeBroadcastStreamRef.current) {
      for (const track of activeBroadcastStreamRef.current.getTracks()) {
        track.stop();
      }
      activeBroadcastStreamRef.current = null;
    }
    setBroadcastState((prev) => ({ ...prev, active: false }));
    await transport.setLocalMediaStream(null);
    await instanceRef.current?.pause().catch(() => {});

    const vm = viewModelRef.current;
    if (vm.snapshot?.playback.status === 'playing') {
      await session.dispatchAction({
        type: 'pause',
        positionSeconds: instanceRef.current?.getState().currentTime ?? 0,
      });
    }
  }, [transport, session]);

  const onDismissEmbedBlocked = useCallback(() => {
    setEmbedBlocked(null);
  }, []);

  return useMemo<StageMediaController>(
    () => ({
      mountContainerRef,
      providerInstance,
      playbackState,
      telemetry,
      qualityLevels,
      audioTracks,
      ambientVideoElement,
      needsAudioUnlock,
      embedBlocked,
      localFileStatus,
      broadcastState,
      onUnlockAudio,
      onSelectQuality,
      onSelectAudioTrack,
      onTogglePiP,
      onSelectLocalFile,
      onStartTabCapture,
      onUpdateBroadcastConfig,
      onStopBroadcast,
      onDismissEmbedBlocked,
    }),
    [
      mountContainerRef,
      providerInstance,
      playbackState,
      telemetry,
      qualityLevels,
      audioTracks,
      ambientVideoElement,
      needsAudioUnlock,
      embedBlocked,
      localFileStatus,
      broadcastState,
      onUnlockAudio,
      onSelectQuality,
      onSelectAudioTrack,
      onTogglePiP,
      onSelectLocalFile,
      onStartTabCapture,
      onUpdateBroadcastConfig,
      onStopBroadcast,
      onDismissEmbedBlocked,
    ]
  );
}
