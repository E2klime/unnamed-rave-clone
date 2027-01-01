import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import { usePreferencesStore } from '../../app/preferences-store';
import { useI18n } from '../../i18n';
import type { PlatformBridge, PlatformLifecycleState } from '../../platform/types';
import { createSubtitleTrackData } from '../../providers/direct-media/subtitles';
import { formatTimecode } from '../../providers/shared/timecode';
import type { AspectFitMode, WebRtcBroadcastConfig } from '../../providers/types';
import type {
  AttributionNotice,
  RoomSessionController,
  RoomSessionViewModel,
} from '../../sync/types';
import { MOTION_TOKENS, PROVIDER_BRAND_TOKENS } from '../../theme/tokens';
import { KadrButton } from '../components/Primitives';
import {
  ActivityIcon,
  AspectIcon,
  CheckIcon,
  CloseIcon,
  ExitFullscreenIcon,
  FileVideoIcon,
  FullscreenIcon,
  HandPointerIcon,
  LinkIcon,
  PanelRightIcon,
  PauseIcon,
  PipIcon,
  PlayIcon,
  ProviderBrandIcon,
  RadioIcon,
  RefreshIcon,
  ScreenShareIcon,
  ShareIcon,
  SubtitlesIcon,
  TimerIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from '../icons';
import type { StageMediaController } from '../types';
import { AmbientEdgeCanvas } from './AmbientEdgeCanvas';
import { CountdownOverlay } from './CountdownOverlay';
import { FloatingStageOverlays } from './FloatingStageOverlays';

export interface VideoStageProps {
  readonly bridge: PlatformBridge;
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly stage: StageMediaController;
  readonly posture: 'desktop' | 'mobile-portrait' | 'mobile-landscape';
  readonly lifecycleState: PlatformLifecycleState;
  readonly dataSaverActive: boolean;
  readonly isFullscreen: boolean;
  readonly onToggleFullscreen: () => void;
  readonly onOpenTelemetry: () => void;
  readonly onOpenInvite: () => void;
  readonly onOpenPasteLink: () => void;
  readonly onOpenCountdownModal?: () => void;
  readonly onToggleLandscapeChat?: () => void;
  readonly landscapeChatOpen?: boolean;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

function formatSignedMs(ms: number): string {
  const rounded = Math.round(ms);
  return rounded >= 0 ? `+${rounded} ms` : `${rounded} ms`;
}

function getShortRouteLabel(
  route: RoomSessionViewModel['transportHealth']['selfRoute'],
  relayLabel: string,
  localLabel: string
): string {
  switch (route) {
    case 'lan-host':
      return 'LAN';
    case 'direct-p2p':
      return 'P2P';
    case 'turn-relay':
      return 'TURN';
    case 'neutral-relay':
      return relayLabel;
    case 'ws-signaling':
      return 'WS';
    default:
      return localLabel;
  }
}

export function VideoStage({
  bridge,
  session,
  viewModel,
  stage,
  posture,
  lifecycleState,
  dataSaverActive,
  isFullscreen,
  onToggleFullscreen,
  onOpenTelemetry,
  onOpenInvite,
  onOpenPasteLink,
  onOpenCountdownModal,
  onToggleLandscapeChat,
  landscapeChatOpen,
}: VideoStageProps) {
  const { t } = useI18n();

  const ambientCanvasEnabled = usePreferencesStore((s) => s.ambientCanvasEnabled);
  const volume = usePreferencesStore((s) => s.volume);
  const muted = usePreferencesStore((s) => s.muted);
  const aspectFitMode = usePreferencesStore((s) => s.aspectFitMode);
  const audioOnlyMode = usePreferencesStore((s) => s.audioOnlyMode);
  const nativeControlsPassthrough = usePreferencesStore((s) => s.nativeControlsPassthrough);
  const zenMode = usePreferencesStore((s) => s.zenMode);
  const fullscreenChatOverlay = usePreferencesStore((s) => s.fullscreenChatOverlay);
  const fullscreenChatOpacity = usePreferencesStore((s) => s.fullscreenChatOpacity);
  const fullscreenChatPosition = usePreferencesStore((s) => s.fullscreenChatPosition);
  const muteFloatingReactions = usePreferencesStore((s) => s.muteFloatingReactions);
  const subtitleStyle = usePreferencesStore((s) => s.subtitleStyle);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);
  const updateSubtitleStyle = usePreferencesStore((s) => s.updateSubtitleStyle);

  const stageRef = useRef<HTMLDivElement>(null);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const localFileInputRef = useRef<HTMLInputElement>(null);

  const [hudVisible, setHudVisible] = useState(true);
  const [draggingSubtitle, setDraggingSubtitle] = useState(false);
  const [openMenu, setOpenMenu] = useState<'quality' | 'speed' | 'subtitles' | 'audio' | null>(null);
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const [dismissedAttributionId, setDismissedAttributionId] = useState<string | null>(null);

  const snapshot = viewModel.snapshot;
  const playbackRef = snapshot?.playback ?? null;
  const currentMedia = playbackRef?.media ?? null;
  const governance = snapshot?.governance;
  const playbackState = stage.playbackState;
  const capabilities = stage.providerInstance?.capabilities;

  const canControlPlayback =
    viewModel.localRole === 'host' ||
    viewModel.localRole === 'co-host' ||
    Boolean(governance?.viewersCanControlPlayback);

  const isPlaying = playbackState.status === 'playing' || playbackRef?.status === 'playing';
  const duration = playbackState.duration ?? currentMedia?.durationSeconds ?? 0;
  const displayTime = scrubValue ?? playbackState.currentTime;
  const isLive = Boolean(playbackState.isLive || currentMedia?.isLive || capabilities?.isLive);

  const providerToken = currentMedia ? PROVIDER_BRAND_TOKENS[currentMedia.providerId] : null;
  const isLocalHashMatch =
    currentMedia?.providerId === 'local-file' &&
    currentMedia.extra?.mode === 'hash-match' &&
    Boolean(currentMedia.localFingerprint);

  const isHostBroadcasting = viewModel.isHost && stage.broadcastState.active;

  // Auto-hide HUD after 2.2s idle
  const bumpHudVisibility = useCallback(() => {
    setHudVisible(true);
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
    }
    if (isPlaying && !openMenu) {
      idleTimerRef.current = setTimeout(() => {
        setHudVisible(false);
      }, MOTION_TOKENS.hudIdleHideMs);
    }
  }, [isPlaying, openMenu]);

  useEffect(() => {
    if (!isPlaying || openMenu || !currentMedia) {
      setHudVisible(true);
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
      }
      return;
    }
    bumpHudVisibility();
    return () => {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
      }
    };
  }, [isPlaying, openMenu, currentMedia, bumpHudVisibility]);

  // Latest Open-Party / playback attribution toast (visible for 6s)
  const [nowTs, setNowTs] = useState(() => Date.now());
  useEffect(() => {
    if (viewModel.recentAttributions.length === 0) return;
    const id = window.setInterval(() => setNowTs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [viewModel.recentAttributions.length]);

  const activeAttribution: AttributionNotice | null = useMemo(() => {
    const recent = viewModel.recentAttributions[0];
    if (!recent) return null;
    if (recent.id === dismissedAttributionId) return null;
    if (nowTs - recent.timestampMs > 6000) return null;
    return recent;
  }, [viewModel.recentAttributions, dismissedAttributionId, nowTs]);

  const formatAttributionText = (notice: AttributionNotice): string => {
    const time = formatTimecode(notice.positionSeconds ?? 0);
    switch (notice.actionType) {
      case 'pause':
        return t('toast.pausedBy', { name: notice.actorName, time });
      case 'play':
        return t('toast.resumedBy', { name: notice.actorName, time });
      case 'seek':
        return t('toast.seekedBy', { name: notice.actorName, time });
      case 'rate':
        return t('toast.rateChangedBy', {
          name: notice.actorName,
          rate: notice.playbackRate ?? 1,
        });
      case 'media':
        return t('toast.mediaLoadedBy', {
          name: notice.actorName,
          title: notice.mediaTitle ?? '',
        });
      case 'skip':
        return t('toast.skippedBy');
      case 'host-failover':
        return t('toast.hostFailover', { name: notice.actorName });
      case 'buffering-wait':
        return t('toast.waitingForBuffer', { name: notice.actorName });
    }
  };

  // Buffering wait banner names
  const bufferingWaitNames = useMemo(() => {
    if (playbackRef?.status !== 'buffering-wait' || !snapshot) return null;
    const names = playbackRef.waitingForPeerIds
      .map((id) => snapshot.participants.find((p) => p.peerId === id)?.displayName)
      .filter(Boolean);
    return names.length > 0 ? names.join(', ') : t('common.viewer');
  }, [playbackRef, snapshot, t]);

  // Handlers
  const handleTogglePlayPause = () => {
    if (!canControlPlayback || !currentMedia) return;
    bridge.triggerHaptic('light');
    if (isPlaying) {
      void session.dispatchAction({
        type: 'pause',
        positionSeconds: playbackState.currentTime,
      });
    } else {
      void session.dispatchAction({
        type: 'play',
        positionSeconds: playbackState.currentTime,
      });
    }
  };

  const handleSeekCommit = (seconds: number) => {
    setScrubValue(null);
    if (!canControlPlayback || isLive) return;
    void session.dispatchAction({ type: 'seek', positionSeconds: seconds });
  };

  const handleVolumeChange = (nextVol: number) => {
    updatePreferences({ volume: nextVol, muted: nextVol === 0 });
    stage.providerInstance?.setVolume(nextVol);
    stage.providerInstance?.setMuted(nextVol === 0);
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    updatePreferences({ muted: nextMuted });
    stage.providerInstance?.setMuted(nextMuted);
  };

  const handleCycleAspect = () => {
    const order: AspectFitMode[] = ['fit', 'fill', 'vertical-stage'];
    const idx = order.indexOf(aspectFitMode);
    const next = order[(idx + 1) % order.length];
    updatePreferences({ aspectFitMode: next });
    stage.providerInstance?.setAspectFitMode?.(next);
  };

  const handleSubtitleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    if (!/\.(vtt|srt)$/i.test(file.name)) return;
    const text = await file.text();
    const track = createSubtitleTrackData({
      id: `sub_${Date.now().toString(36)}`,
      label: file.name.replace(/\.(vtt|srt)$/i, ''),
      rawContent: text,
      fileName: file.name,
      addedByPeerId: viewModel.localPeerId,
    });
    if (track.cues.length > 0) {
      updateSubtitleStyle({ enabled: true });
      await session.dispatchAction({ type: 'shareSubtitle', track });
    }
  };

  const handleStageDragOver = (e: DragEvent<HTMLDivElement>) => {
    const hasFiles = Array.from(e.dataTransfer.types).includes('Files');
    if (hasFiles) {
      e.preventDefault();
      if (!draggingSubtitle) setDraggingSubtitle(true);
    }
  };

  const handleStageDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingSubtitle(false);
  };

  const handleStageDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDraggingSubtitle(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (/\.(vtt|srt)$/i.test(file.name)) {
      void handleSubtitleFiles(e.dataTransfer.files);
    } else if (file.type.startsWith('video/') || file.type.startsWith('audio/')) {
      void stage.onSelectLocalFile(file, 'hash-match');
    }
  };

  // Sync pill status color & text
  const driftMs = viewModel.diagnostics.driftMs;
  const absDrift = Math.abs(driftMs);
  const isLockedInSync = viewModel.diagnostics.isLockedInSync;
  const syncDotColor =
    absDrift < 120
      ? 'var(--kadr-status-ok)'
      : absDrift < 600
        ? 'var(--kadr-status-warn)'
        : 'var(--kadr-status-danger)';

  const aspectStageClass =
    aspectFitMode === 'vertical-stage'
      ? 'max-w-[420px] mx-auto aspect-[9/16] max-h-full'
      : 'w-full h-full';

  const aspectLabel =
    aspectFitMode === 'fill'
      ? t('hud.aspectFill')
      : aspectFitMode === 'vertical-stage'
        ? t('hud.aspectVertical')
        : t('hud.aspectFit');

  const showFloatingChat =
    fullscreenChatOverlay && (zenMode || isFullscreen || posture === 'mobile-landscape');

  return (
    <div
      ref={stageRef}
      role="region"
      aria-label={t('a11y.videoStage')}
      onMouseMove={bumpHudVisibility}
      onMouseLeave={() => {
        if (isPlaying && !openMenu) setHudVisible(false);
      }}
      onDragOver={handleStageDragOver}
      onDragLeave={handleStageDragLeave}
      onDrop={handleStageDrop}
      className="relative w-full h-full bg-black overflow-hidden select-none flex items-center justify-center"
    >
      {/* 2px authentic provider color top hairline */}
      {providerToken ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 right-0 h-[2px] z-30"
          style={{ backgroundColor: providerToken.oklch }}
        />
      ) : null}

      {/* Cinema Ambient Edge Canvas (samples actual direct/local video frames) */}
      <AmbientEdgeCanvas
        videoElement={stage.ambientVideoElement}
        enabled={ambientCanvasEnabled && !audioOnlyMode && Boolean(capabilities?.supportsAmbientCanvas)}
        paused={!isPlaying}
        lifecycleState={lifecycleState}
        dataSaverActive={dataSaverActive}
      />

      {/* Media Provider Mount Surface */}
      <div
        className={`relative z-10 overflow-hidden bg-black ${aspectStageClass}`}
        style={{
          transform: aspectFitMode === 'fill' ? 'scale(1.14)' : undefined,
        }}
      >
        <div ref={stage.mountContainerRef} className="w-full h-full" />
      </div>

      {/* Audio-Only / Radio Studio Overlay */}
      {audioOnlyMode && currentMedia ? (
        <div className="absolute inset-0 z-15 flex flex-col items-center justify-center bg-[var(--kadr-bg-canvas)] px-6 text-center gap-3">
          <div className="h-12 w-12 rounded-full bg-[var(--kadr-bg-elevated)] border border-[var(--kadr-border-strong)] flex items-center justify-center text-[var(--kadr-accent)]">
            <RadioIcon size={22} />
          </div>
          <div className="space-y-1 max-w-md">
            <div className="text-xs font-medium uppercase tracking-wider text-[var(--kadr-text-muted)]">
              {t('hud.audioOnly')}
            </div>
            <div className="text-sm font-semibold text-[var(--kadr-text-primary)] truncate">
              {currentMedia.title || currentMedia.canonicalUrl}
            </div>
            <div className="tabular-nums text-xs text-[var(--kadr-text-secondary)]">
              {isLive
                ? t('hud.liveBadge')
                : `${formatTimecode(displayTime)}${duration > 0 ? ` / ${formatTimecode(duration)}` : ''}`}
            </div>
          </div>
          <KadrButton
            size="xs"
            variant="secondary"
            onClick={() => {
              updatePreferences({ audioOnlyMode: false });
              stage.providerInstance?.setAudioOnlyMode?.(false);
            }}
          >
            {t('common.disable')}
          </KadrButton>
        </div>
      ) : null}

      {/* Empty Stage Placeholder */}
      {!currentMedia ? (
        <div className="absolute inset-0 z-15 flex flex-col items-center justify-center bg-[var(--kadr-bg-canvas)] p-6 text-center">
          <div className="max-w-sm space-y-3">
            <div className="text-sm font-semibold text-[var(--kadr-text-primary)]">
              {t('hud.emptyStageTitle')}
            </div>
            <p className="text-xs text-[var(--kadr-text-secondary)] leading-relaxed">
              {t('hud.emptyStageHint')}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <KadrButton size="sm" variant="primary" onClick={onOpenPasteLink}>
                <LinkIcon size={14} />
                <span>{t('room.pasteLink')}</span>
              </KadrButton>
              <KadrButton
                size="sm"
                variant="secondary"
                onClick={() => localFileInputRef.current?.click()}
              >
                <FileVideoIcon size={14} />
                <span>{t('launch.pickFile')}</span>
              </KadrButton>
              {bridge.supportsDisplayCapture() && canControlPlayback ? (
                <KadrButton
                  size="sm"
                  variant="secondary"
                  onClick={() => void stage.onStartTabCapture()}
                >
                  <ScreenShareIcon size={14} />
                  <span>{t('launch.shareTab')}</span>
                </KadrButton>
              ) : null}
              {onOpenCountdownModal && canControlPlayback ? (
                <KadrButton size="sm" variant="secondary" onClick={onOpenCountdownModal}>
                  <TimerIcon size={14} />
                  <span>{t('countdown.title')}</span>
                </KadrButton>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* Hidden inputs for subtitle & local file selection */}
      <input
        ref={subtitleInputRef}
        type="file"
        accept=".vtt,.srt,text/vtt"
        className="hidden"
        onChange={(e) => {
          void handleSubtitleFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={localFileInputRef}
        type="file"
        accept="video/*,audio/*,.mkv,.webm,.mp4,.m4v"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void stage.onSelectLocalFile(file, 'hash-match');
          }
          e.target.value = '';
        }}
      />

      {/* Subtitle / File Drag-and-Drop Hairline Indicator */}
      {draggingSubtitle ? (
        <div className="pointer-events-none absolute inset-2 z-40 rounded-lg border-2 border-dashed border-[var(--kadr-accent)] bg-black/55 flex items-center justify-center">
          <div className="px-4 py-2 rounded-lg bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] text-xs font-medium text-[var(--kadr-text-primary)]">
            {t('options.uploadSubtitles')}
          </div>
        </div>
      ) : null}

      {/* Local File Mode A (Zero-Upload Hash-Match) Picker Overlay for Peers */}
      {isLocalHashMatch &&
      stage.localFileStatus.state !== 'matched' &&
      currentMedia?.localFingerprint ? (
        <div className="absolute inset-0 z-25 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--kadr-text-primary)]">
              <FileVideoIcon size={15} className="text-[var(--kadr-accent)]" />
              <span>{t('localFile.modeHashMatch')}</span>
            </div>
            <p className="text-xs text-[var(--kadr-text-secondary)] leading-relaxed">
              {t('localFile.modeHashMatchDesc')}
            </p>
            <div className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2.5 space-y-1 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--kadr-text-muted)]">{t('localFile.expectedFile')}</span>
                <span className="font-medium text-[var(--kadr-text-primary)] truncate">
                  {currentMedia.localFingerprint.fileName}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[var(--kadr-text-muted)]">SHA-256</span>
                <span className="tabular-nums text-[var(--kadr-text-secondary)]">
                  {currentMedia.localFingerprint.partialSha256Hex.slice(0, 16)}… ·{' '}
                  {(currentMedia.localFingerprint.byteLength / (1024 * 1024)).toFixed(1)} MB
                </span>
              </div>
            </div>

            {stage.localFileStatus.state === 'hashing' ? (
              <div className="text-xs text-[var(--kadr-status-info)]">
                {t('localFile.hashingFile')}
              </div>
            ) : null}

            {stage.localFileStatus.state === 'mismatch' ? (
              <div className="rounded-md px-2.5 py-2 text-xs bg-[color-mix(in_oklch,var(--kadr-status-danger)_16%,transparent)] border border-[color-mix(in_oklch,var(--kadr-status-danger)_40%,transparent)] text-[var(--kadr-status-danger)]">
                <div className="font-medium">{t('localFile.hashMismatch')}</div>
                <div className="text-[11px] opacity-90 mt-0.5">
                  {t('localFile.hashMismatchDesc')}
                </div>
              </div>
            ) : null}

            <div className="flex justify-end">
              <KadrButton
                variant="primary"
                size="sm"
                onClick={() => localFileInputRef.current?.click()}
              >
                <FileVideoIcon size={14} />
                <span>{t('localFile.selectMatchingFile')}</span>
              </KadrButton>
            </div>
          </div>
        </div>
      ) : null}

      {/* YouTube 101 / 150 Embed Blocked Fallback Prompt */}
      {stage.embedBlocked ? (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/82 p-4">
          <div className="w-full max-w-md rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="text-sm font-semibold text-[var(--kadr-text-primary)]">
                {t('hud.embedBlockedTitle')}
              </div>
              {stage.onDismissEmbedBlocked ? (
                <button
                  type="button"
                  onClick={stage.onDismissEmbedBlocked}
                  aria-label={t('common.close')}
                  className="text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                >
                  <CloseIcon size={15} />
                </button>
              ) : null}
            </div>
            <p className="text-xs text-[var(--kadr-text-secondary)] leading-relaxed">
              {t('hud.embedBlockedDesc')}
            </p>
            <div className="tabular-nums text-[10px] text-[var(--kadr-text-muted)]">
              #{stage.embedBlocked.code}
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {stage.embedBlocked.suggestTabCapture &&
              canControlPlayback &&
              bridge.supportsDisplayCapture() ? (
                <KadrButton
                  variant="primary"
                  size="sm"
                  onClick={() => void stage.onStartTabCapture()}
                >
                  <ScreenShareIcon size={14} />
                  <span>{t('hud.switchToTabCapture')}</span>
                </KadrButton>
              ) : null}
              <KadrButton variant="secondary" size="sm" onClick={onOpenPasteLink}>
                <LinkIcon size={14} />
                <span>{t('hud.pasteAlternateLink')}</span>
              </KadrButton>
            </div>
          </div>
        </div>
      ) : null}

      {/* Mobile WebView / Browser Single-Gesture Audio & Autoplay Unlocker */}
      {currentMedia && (stage.needsAudioUnlock || playbackState.autoplayBlocked) ? (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/58 p-4">
          <button
            type="button"
            onPointerUp={(e) => {
              e.stopPropagation();
              bridge.triggerHaptic('medium');
              void stage.onUnlockAudio();
            }}
            onClick={(e) => {
              e.stopPropagation();
              // Fallback for keyboard Enter/Space activation
              if (e.detail === 0) {
                void stage.onUnlockAudio();
              }
            }}
            className="flex flex-col items-center gap-1.5 px-5 py-3.5 rounded-xl bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] hover:bg-[var(--kadr-accent-hover)] active:scale-[0.98] kadr-transition-fast cursor-pointer shadow-lg"
          >
            <span className="flex items-center gap-2 text-sm font-semibold">
              <VolumeIcon size={17} />
              <span>{t('hud.joinLiveEnableAudio')}</span>
            </span>
            <span className="text-[11px] opacity-85">{t('hud.tapToUnlock')}</span>
          </button>
        </div>
      ) : null}

      {/* Host WebRTC Broadcast Compact Telemetry & Controls Bar (Mode B) */}
      {isHostBroadcasting ? (
        <div className="absolute top-12 left-3 z-25 flex flex-wrap items-center gap-2 rounded-lg bg-black/82 border border-white/15 px-2.5 py-1.5 text-[11px] text-white">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <span className="h-2 w-2 rounded-full bg-[var(--kadr-status-danger)]" />
            <span>{t('localFile.streamingLive')}</span>
          </span>
          <select
            aria-label={t('localFile.broadcastResolution')}
            value={stage.broadcastState.config.maxHeight}
            onChange={(e) => {
              const h = Number(e.target.value);
              const w = h === 1080 ? 1920 : h === 720 ? 1280 : 854;
              void stage.onUpdateBroadcastConfig({ maxWidth: w, maxHeight: h });
            }}
            className="tabular-nums bg-white/10 text-white rounded px-1.5 py-0.5 text-[11px] focus:outline-none"
          >
            <option value={480} className="text-black">480p</option>
            <option value={720} className="text-black">720p</option>
            <option value={1080} className="text-black">1080p</option>
          </select>
          <select
            aria-label={t('localFile.broadcastFps')}
            value={stage.broadcastState.config.maxFps}
            onChange={(e) =>
              void stage.onUpdateBroadcastConfig({
                maxFps: Number(e.target.value) as WebRtcBroadcastConfig['maxFps'],
              })
            }
            className="tabular-nums bg-white/10 text-white rounded px-1.5 py-0.5 text-[11px] focus:outline-none"
          >
            <option value={30} className="text-black">30 fps</option>
            <option value={60} className="text-black">60 fps</option>
          </select>
          <select
            aria-label={t('localFile.broadcastBitrate')}
            value={stage.broadcastState.config.maxBitrateKbps}
            onChange={(e) =>
              void stage.onUpdateBroadcastConfig({ maxBitrateKbps: Number(e.target.value) })
            }
            className="tabular-nums bg-white/10 text-white rounded px-1.5 py-0.5 text-[11px] focus:outline-none"
          >
            <option value={1500} className="text-black">1.5 Mbps</option>
            <option value={3000} className="text-black">3 Mbps</option>
            <option value={4500} className="text-black">4.5 Mbps</option>
            <option value={8000} className="text-black">8 Mbps</option>
            <option value={12000} className="text-black">12 Mbps</option>
          </select>
          <button
            type="button"
            onClick={() => void stage.onStopBroadcast()}
            className="px-2 py-0.5 rounded bg-[var(--kadr-status-danger)] text-white font-medium cursor-pointer"
          >
            {t('localFile.stopBroadcast')}
          </button>
        </div>
      ) : null}

      {/* Wait on Buffering Peers Inline Banner */}
      {bufferingWaitNames ? (
        <div className="absolute top-12 left-1/2 -translate-x-1/2 z-25 flex items-center gap-2.5 rounded-full bg-black/85 border border-white/15 px-3.5 py-1.5 text-xs text-white whitespace-nowrap">
          <span className="h-2 w-2 rounded-full bg-[var(--kadr-status-warn)]" />
          <span>{t('hud.waitingForBuffer', { name: bufferingWaitNames })}</span>
          {canControlPlayback ? (
            <button
              type="button"
              onClick={() => void session.dispatchAction({ type: 'skipBufferingWait' })}
              className="text-[11px] font-semibold text-[var(--kadr-accent)] hover:underline cursor-pointer"
            >
              {t('hud.skipWait')}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Open-Party / Playback Attribution Inline Toast */}
      {activeAttribution && !bufferingWaitNames ? (
        <div className="absolute top-12 left-1/2 -translate-x-1/2 z-25 flex items-center gap-2.5 rounded-full bg-black/82 border border-white/15 px-3.5 py-1.5 text-xs text-white max-w-[90%]">
          <span className="truncate">{formatAttributionText(activeAttribution)}</span>
          {activeAttribution.canQuickResume && canControlPlayback ? (
            <button
              type="button"
              onClick={() => {
                setDismissedAttributionId(activeAttribution.id);
                void session.dispatchAction({
                  type: 'play',
                  positionSeconds: activeAttribution.positionSeconds ?? playbackState.currentTime,
                });
              }}
              className="shrink-0 text-[11px] font-semibold text-[var(--kadr-accent)] hover:underline cursor-pointer"
            >
              {t('hud.resume')}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Synchronized 3-2-1 Countdown Overlay */}
      <CountdownOverlay
        countdown={snapshot?.countdown ?? null}
        clockOffsetMs={viewModel.diagnostics.clockEstimate.offsetMs}
        participants={snapshot?.participants ?? []}
        canCancel={viewModel.localRole === 'host' || viewModel.localRole === 'co-host'}
        onCancel={() => void session.dispatchAction({ type: 'cancelCountdown' })}
      />

      {/* Floating Zen Chat + Floating Vector Reactions */}
      <FloatingStageOverlays
        messages={snapshot?.recentChat ?? []}
        reactions={viewModel.recentReactions}
        showFloatingChat={showFloatingChat}
        floatingChatPosition={fullscreenChatPosition}
        floatingChatOpacity={fullscreenChatOpacity}
        muteReactions={muteFloatingReactions}
      />

      {/* Native Controls Passthrough Mode: pointer-events pass straight to embed, corner return pill */}
      {nativeControlsPassthrough && currentMedia ? (
        <div className="pointer-events-none absolute inset-0 z-25">
          <div className="pointer-events-auto absolute top-2.5 right-2.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                updatePreferences({ nativeControlsPassthrough: false });
                stage.providerInstance?.setNativeControlsPassthrough?.(false);
              }}
              aria-label={t('a11y.nativeControlsToggle')}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-black/82 border border-white/20 text-[11px] font-medium text-white hover:bg-black cursor-pointer kadr-transition-fast"
            >
              <HandPointerIcon size={12} className="text-[var(--kadr-accent)]" />
              <span>{t('hud.customHud')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Custom Studio Hybrid HUD (auto-hides after 2.2s idle) */}
      {!nativeControlsPassthrough && currentMedia ? (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              if (openMenu) {
                setOpenMenu(null);
              } else if (posture !== 'desktop') {
                setHudVisible((v) => !v);
              } else {
                handleTogglePlayPause();
              }
            }
          }}
          className={`absolute inset-0 z-20 flex flex-col justify-between kadr-transition ${
            hudVisible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {/* Top HUD Scrim */}
          <div
            className={`flex items-center justify-between gap-2 px-3 py-2 bg-gradient-to-b from-black/80 via-black/45 to-transparent ${
              hudVisible ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <ProviderBrandIcon providerId={currentMedia.providerId} size={14} />
              <span className="text-xs font-medium text-white truncate">
                {currentMedia.title || currentMedia.canonicalUrl}
              </span>
              {isLive ? (
                <span className="inline-flex items-center gap-1 shrink-0 px-1.5 py-0.5 rounded bg-[var(--kadr-status-danger)] text-white text-[10px] font-semibold tracking-wide">
                  <span>{t('hud.liveBadge')}</span>
                  {typeof playbackState.liveEdgeLatencySeconds === 'number' ? (
                    <span className="tabular-nums opacity-90">
                      {playbackState.liveEdgeLatencySeconds.toFixed(1)}s
                    </span>
                  ) : null}
                </span>
              ) : null}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {/* Native Controls Passthrough 1-click toggle */}
              <button
                type="button"
                onClick={() => {
                  updatePreferences({ nativeControlsPassthrough: true });
                  stage.providerInstance?.setNativeControlsPassthrough?.(true);
                }}
                title={t('hud.nativeControls')}
                aria-label={t('a11y.nativeControlsToggle')}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-black/55 hover:bg-black/80 border border-white/15 text-[11px] text-white/90 cursor-pointer kadr-transition-fast"
              >
                <HandPointerIcon size={12} />
                <span className="hidden sm:inline">{t('hud.nativeControls')}</span>
              </button>

              {posture === 'desktop' ? (
                <>
                  <button
                    type="button"
                    onClick={onOpenPasteLink}
                    title={t('room.openPasteBar')}
                    className="inline-flex items-center justify-center h-7 w-7 rounded-md bg-black/55 hover:bg-black/80 border border-white/15 text-white/90 cursor-pointer"
                  >
                    <LinkIcon size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={onOpenInvite}
                    title={t('room.invite')}
                    aria-label={t('a11y.openInvite')}
                    className="inline-flex items-center justify-center h-7 w-7 rounded-md bg-black/55 hover:bg-black/80 border border-white/15 text-white/90 cursor-pointer"
                  >
                    <ShareIcon size={13} />
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePreferences({ zenMode: !zenMode })}
                    title={t('room.zenShortcutHint')}
                    aria-label={t('a11y.zenModeToggle')}
                    className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[11px] cursor-pointer kadr-transition-fast ${
                      zenMode
                        ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] border-transparent'
                        : 'bg-black/55 hover:bg-black/80 border-white/15 text-white/90'
                    }`}
                  >
                    <PanelRightIcon size={13} />
                    <span className="hidden lg:inline">
                      {zenMode ? t('room.exitZenMode') : t('room.zenMode')}
                    </span>
                  </button>
                </>
              ) : null}

              {posture === 'mobile-landscape' && onToggleLandscapeChat ? (
                <button
                  type="button"
                  onClick={onToggleLandscapeChat}
                  className={`inline-flex items-center gap-1 h-7 px-2 rounded-md border text-[11px] cursor-pointer ${
                    landscapeChatOpen
                      ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] border-transparent'
                      : 'bg-black/55 border-white/15 text-white'
                  }`}
                >
                  <PanelRightIcon size={13} />
                  <span>{t('room.tabs.chat')}</span>
                </button>
              ) : null}
            </div>
          </div>

          {/* Bottom HUD Controls Scrim */}
          <div
            className={`px-3 pt-4 pb-2 bg-gradient-to-t from-black/88 via-black/55 to-transparent space-y-1.5 ${
              hudVisible ? 'pointer-events-auto' : 'pointer-events-none'
            }`}
          >
            {/* Precision Timeline Scrubber */}
            {!isLive && duration > 0 ? (
              <div className="relative flex items-center h-4">
                <div className="pointer-events-none absolute left-0 right-0 h-[3px] rounded-full bg-white/22 overflow-hidden">
                  <div
                    className="h-full bg-white/35"
                    style={{
                      width: `${Math.min(
                        100,
                        ((displayTime + playbackState.bufferedAheadSeconds) / duration) * 100
                      )}%`,
                    }}
                  />
                  <div
                    className="absolute top-0 left-0 h-full bg-[var(--kadr-accent)]"
                    style={{ width: `${Math.min(100, (displayTime / duration) * 100)}%` }}
                  />
                </div>
                <input
                  type="range"
                  aria-label={t('a11y.seekSlider')}
                  min={0}
                  max={duration}
                  step={0.5}
                  disabled={!canControlPlayback}
                  value={Math.min(duration, displayTime)}
                  onChange={(e) => setScrubValue(Number(e.target.value))}
                  onMouseUp={(e) => handleSeekCommit(Number(e.currentTarget.value))}
                  onTouchEnd={(e) => handleSeekCommit(Number(e.currentTarget.value))}
                  onKeyUp={(e) => handleSeekCommit(Number(e.currentTarget.value))}
                  className="kadr-seek relative z-10 w-full disabled:cursor-default"
                />
              </div>
            ) : null}

            {/* Primary Control Strip */}
            <div className="flex items-center justify-between gap-2">
              {/* Left: Play/Pause + Volume + Timecode */}
              <div className="flex items-center gap-1.5 min-w-0">
                <button
                  type="button"
                  onClick={handleTogglePlayPause}
                  disabled={!canControlPlayback}
                  title={
                    canControlPlayback
                      ? isPlaying
                        ? t('hud.pause')
                        : t('hud.play')
                      : t('hud.hostOnlyControlsHint')
                  }
                  aria-label={t('a11y.playPauseButton')}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white/10 hover:bg-white/18 text-white disabled:opacity-45 cursor-pointer kadr-transition-fast"
                >
                  {isPlaying ? <PauseIcon size={15} /> : <PlayIcon size={15} />}
                </button>

                {/* Volume & Mute */}
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleToggleMute}
                    aria-label={t('a11y.muteButton')}
                    title={muted ? t('hud.unmute') : t('hud.mute')}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/12 cursor-pointer"
                  >
                    {muted || volume === 0 ? (
                      <VolumeMuteIcon size={15} />
                    ) : (
                      <VolumeIcon size={15} />
                    )}
                  </button>
                  <input
                    type="range"
                    aria-label={t('a11y.volumeSlider')}
                    min={0}
                    max={1}
                    step={0.02}
                    value={muted ? 0 : volume}
                    onChange={(e) => handleVolumeChange(Number(e.target.value))}
                    className="kadr-range w-14 sm:w-20 hidden xs:block sm:block"
                  />
                </div>

                {/* Tabular Timecode */}
                <span className="tabular-nums text-[11px] text-white/90 whitespace-nowrap ml-1">
                  {isLive
                    ? t('hud.liveBadge')
                    : `${formatTimecode(displayTime)}${duration > 0 ? ` / ${formatTimecode(duration)}` : ''}`}
                </span>
              </div>

              {/* Right: Sync Pill + Menus + Aspect + PiP + Fullscreen */}
              <div className="flex items-center gap-1 shrink-0 relative">
                {/* Real Telemetry Sync Pill (Desktop / Landscape) */}
                {posture !== 'mobile-portrait' ? (
                  <button
                    type="button"
                    onClick={onOpenTelemetry}
                    aria-label={t('a11y.openTelemetry')}
                    title={t('telemetry.title')}
                    className="inline-flex items-center gap-1.5 h-7 px-2 rounded-full bg-black/60 hover:bg-black/85 border border-white/15 text-[11px] text-white cursor-pointer kadr-transition-fast"
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: syncDotColor }}
                    />
                    <span className="tabular-nums">
                      {isLockedInSync && absDrift < 15 ? t('hud.inSync') : formatSignedMs(driftMs)}
                    </span>
                    <span className="text-white/55">·</span>
                    <span className="text-white/80">
                      {getShortRouteLabel(
                        viewModel.transportHealth.selfRoute,
                        t('chat.transportNostr'),
                        t('chat.transportLocal')
                      )}
                    </span>
                  </button>
                ) : null}

                {/* 1-tap Snap to Host when drifting */}
                {!viewModel.isHost && absDrift >= 140 ? (
                  <button
                    type="button"
                    onClick={() => {
                      bridge.triggerHaptic('light');
                      void session.snapToHost();
                    }}
                    className="inline-flex items-center gap-1 h-7 px-2 rounded-md bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] text-[11px] font-medium cursor-pointer"
                  >
                    <RefreshIcon size={12} />
                    <span className="hidden sm:inline">{t('hud.snapToHost')}</span>
                  </button>
                ) : null}

                {/* Speed Selector */}
                {!isLive && capabilities?.canSetPlaybackRate && canControlPlayback ? (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setOpenMenu(openMenu === 'speed' ? null : 'speed')}
                      title={t('hud.playbackSpeed')}
                      className="tabular-nums h-7 px-1.5 rounded-md text-[11px] text-white/90 hover:bg-white/15 cursor-pointer"
                    >
                      {playbackRef?.playbackRate ?? 1}x
                    </button>
                    {openMenu === 'speed' ? (
                      <div className="absolute bottom-9 right-0 z-40 w-24 rounded-lg bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-1 shadow-xl">
                        {SPEED_OPTIONS.map((rate) => (
                          <button
                            key={rate}
                            type="button"
                            onClick={() => {
                              setOpenMenu(null);
                              void session.dispatchAction({ type: 'setRate', playbackRate: rate });
                            }}
                            className={`w-full flex items-center justify-between px-2 py-1 rounded text-xs tabular-nums cursor-pointer ${
                              (playbackRef?.playbackRate ?? 1) === rate
                                ? 'bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)] font-medium'
                                : 'text-[var(--kadr-text-secondary)] hover:bg-[var(--kadr-bg-elevated)]'
                            }`}
                          >
                            <span>{rate}x</span>
                            {(playbackRef?.playbackRate ?? 1) === rate ? (
                              <CheckIcon size={12} />
                            ) : null}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Subtitles Popover */}
                {capabilities?.supportsSubtitles ? (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setOpenMenu(openMenu === 'subtitles' ? null : 'subtitles')}
                      title={t('hud.subtitles')}
                      className={`inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer ${
                        snapshot?.activeSubtitleId && subtitleStyle.enabled
                          ? 'text-[var(--kadr-accent)] bg-white/12'
                          : 'text-white/90 hover:bg-white/15'
                      }`}
                    >
                      <SubtitlesIcon size={14} />
                    </button>
                    {openMenu === 'subtitles' ? (
                      <div className="absolute bottom-9 right-0 z-40 w-52 rounded-lg bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-1.5 space-y-1 shadow-xl">
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            void session.dispatchAction({ type: 'selectSubtitle', subtitleId: null });
                          }}
                          className={`w-full flex items-center justify-between px-2 py-1 rounded text-xs cursor-pointer ${
                            !snapshot?.activeSubtitleId
                              ? 'bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)]'
                              : 'text-[var(--kadr-text-secondary)] hover:bg-[var(--kadr-bg-elevated)]'
                          }`}
                        >
                          <span>{t('common.off')}</span>
                          {!snapshot?.activeSubtitleId ? <CheckIcon size={12} /> : null}
                        </button>
                        {(snapshot?.sharedSubtitles ?? []).map((track) => (
                          <button
                            key={track.id}
                            type="button"
                            onClick={() => {
                              setOpenMenu(null);
                              updateSubtitleStyle({ enabled: true });
                              void session.dispatchAction({
                                type: 'selectSubtitle',
                                subtitleId: track.id,
                              });
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded text-xs cursor-pointer ${
                              snapshot?.activeSubtitleId === track.id
                                ? 'bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)]'
                                : 'text-[var(--kadr-text-secondary)] hover:bg-[var(--kadr-bg-elevated)]'
                            }`}
                          >
                            <span className="truncate">{track.label}</span>
                            {snapshot?.activeSubtitleId === track.id ? (
                              <CheckIcon size={12} />
                            ) : null}
                          </button>
                        ))}
                        <div className="pt-1 border-t border-[var(--kadr-border-hairline)]">
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenu(null);
                              subtitleInputRef.current?.click();
                            }}
                            className="w-full text-left px-2 py-1 rounded text-xs text-[var(--kadr-accent)] hover:bg-[var(--kadr-bg-elevated)] cursor-pointer"
                          >
                            {t('options.uploadSubtitles')}
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Audio Track Selector (HLS / Multi-track Direct Media) */}
                {stage.audioTracks.length > 1 ? (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setOpenMenu(openMenu === 'audio' ? null : 'audio')}
                      title={t('hud.audioTrack')}
                      className="h-7 px-1.5 rounded-md text-[11px] text-white/90 hover:bg-white/15 cursor-pointer truncate max-w-[84px]"
                    >
                      {stage.audioTracks.find((a) => a.id === playbackState.activeAudioTrackId)
                        ?.label ?? t('hud.audioTrack')}
                    </button>
                    {openMenu === 'audio' ? (
                      <div className="absolute bottom-9 right-0 z-40 w-44 rounded-lg bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-1.5 space-y-1 shadow-xl">
                        {stage.audioTracks.map((track) => (
                          <button
                            key={track.id}
                            type="button"
                            onClick={() => {
                              setOpenMenu(null);
                              void stage.onSelectAudioTrack(track.id);
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-2 py-1 rounded text-xs cursor-pointer ${
                              playbackState.activeAudioTrackId === track.id
                                ? 'bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)] font-medium'
                                : 'text-[var(--kadr-text-secondary)] hover:bg-[var(--kadr-bg-elevated)]'
                            }`}
                          >
                            <span className="truncate">{track.label}</span>
                            {playbackState.activeAudioTrackId === track.id ? (
                              <CheckIcon size={12} />
                            ) : null}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Quality Selector (or Honest Native Controls Passthrough Trigger) */}
                {stage.qualityLevels.length > 1 || capabilities?.requiresNativeControlsForQuality ? (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setOpenMenu(openMenu === 'quality' ? null : 'quality')}
                      title={t('hud.quality')}
                      className="tabular-nums h-7 px-1.5 rounded-md text-[11px] text-white/90 hover:bg-white/15 cursor-pointer"
                    >
                      {stage.qualityLevels.find((q) => q.id === playbackState.activeQualityId)
                        ?.label ?? t('hud.quality')}
                    </button>
                    {openMenu === 'quality' ? (
                      <div className="absolute bottom-9 right-0 z-40 w-44 rounded-lg bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-1.5 space-y-1 shadow-xl">
                        {capabilities?.canSelectQualityProgrammatically &&
                        stage.qualityLevels.length > 0 ? (
                          stage.qualityLevels.map((level) => (
                            <button
                              key={level.id}
                              type="button"
                              onClick={() => {
                                setOpenMenu(null);
                                void stage.onSelectQuality(level.id);
                              }}
                              className={`w-full flex items-center justify-between px-2 py-1 rounded text-xs cursor-pointer ${
                                playbackState.activeQualityId === level.id
                                  ? 'bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)] font-medium'
                                  : 'text-[var(--kadr-text-secondary)] hover:bg-[var(--kadr-bg-elevated)]'
                              }`}
                            >
                              <span className="tabular-nums">{level.label}</span>
                              {playbackState.activeQualityId === level.id ? (
                                <CheckIcon size={12} />
                              ) : null}
                            </button>
                          ))
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setOpenMenu(null);
                              updatePreferences({ nativeControlsPassthrough: true });
                              stage.providerInstance?.setNativeControlsPassthrough?.(true);
                            }}
                            className="w-full text-left px-2 py-1.5 rounded text-xs text-[var(--kadr-text-primary)] hover:bg-[var(--kadr-bg-elevated)] cursor-pointer"
                          >
                            {t('hud.nativeControls')}
                          </button>
                        )}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Aspect Fit Cycle */}
                <button
                  type="button"
                  onClick={handleCycleAspect}
                  title={aspectLabel}
                  className="hidden sm:inline-flex items-center gap-1 h-7 px-1.5 rounded-md text-[11px] text-white/90 hover:bg-white/15 cursor-pointer"
                >
                  <AspectIcon size={13} />
                  <span className="hidden md:inline">{aspectLabel}</span>
                </button>

                {/* Audio-Only Toggle */}
                {capabilities?.supportsAudioOnlyMode ? (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !audioOnlyMode;
                      updatePreferences({ audioOnlyMode: next });
                      stage.providerInstance?.setAudioOnlyMode?.(next);
                    }}
                    title={t('hud.audioOnly')}
                    className={`hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer ${
                      audioOnlyMode
                        ? 'text-[var(--kadr-accent)] bg-white/15'
                        : 'text-white/90 hover:bg-white/15'
                    }`}
                  >
                    <RadioIcon size={14} />
                  </button>
                ) : null}

                {/* Picture-in-Picture */}
                {capabilities?.supportsPictureInPicture ? (
                  <button
                    type="button"
                    onClick={() => void stage.onTogglePiP()}
                    title={t('hud.pip')}
                    aria-label={t('a11y.pipButton')}
                    className="hidden sm:inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/15 cursor-pointer"
                  >
                    <PipIcon size={14} />
                  </button>
                ) : null}

                {/* Telemetry shortcut icon on tight mobile */}
                {posture === 'mobile-landscape' ? (
                  <button
                    type="button"
                    onClick={onOpenTelemetry}
                    aria-label={t('a11y.openTelemetry')}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/15 cursor-pointer"
                  >
                    <ActivityIcon size={14} />
                  </button>
                ) : null}

                {/* Fullscreen Toggle */}
                <button
                  type="button"
                  onClick={onToggleFullscreen}
                  title={isFullscreen ? t('hud.exitFullscreen') : t('hud.fullscreen')}
                  aria-label={t('a11y.fullscreenButton')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/15 cursor-pointer"
                >
                  {isFullscreen ? <ExitFullscreenIcon size={14} /> : <FullscreenIcon size={14} />}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
