import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { usePreferencesStore } from '../../app/preferences-store';
import { useI18n } from '../../i18n';
import type {
  NetworkSaveDataInfo,
  PlatformLifecycleState,
  RoomInvitePayload,
  ViewportMetrics,
} from '../../platform/types';
import { getProviderById, resolveMediaInput } from '../../providers/registry';
import { PROVIDER_BRAND_TOKENS } from '../../theme/tokens';
import {
  KadrAvatar,
  KadrButton,
  KadrModal,
  KadrSegmented,
} from '../components/Primitives';
import {
  ChatIcon,
  CloseIcon,
  FileVideoIcon,
  KadrMarkIcon,
  LinkIcon,
  LogOutIcon,
  MicIcon,
  MicOffIcon,
  ProviderBrandIcon,
  QueueIcon,
  ScreenShareIcon,
  ShareIcon,
  SlidersIcon,
  UsersIcon,
} from '../icons';
import { InviteModal } from '../modals/InviteModal';
import { ChatPanel } from '../panels/ChatPanel';
import { ConnectionInspector } from '../panels/ConnectionInspector';
import { OptionsMatrix } from '../panels/OptionsMatrix';
import { QueuePanel } from '../panels/QueuePanel';
import { VoicePeoplePanel } from '../panels/VoicePeoplePanel';
import { VideoStage } from '../stage/VideoStage';
import type { RoomWorkspaceProps } from '../types';

type DesktopDockTab = 'chat' | 'queue' | 'people' | 'options';
type MobileDeckTab = 'chat' | 'queue' | 'people' | 'options';

function formatSignedMs(ms: number): string {
  const rounded = Math.round(ms);
  return rounded >= 0 ? `+${rounded} ms` : `${rounded} ms`;
}

function getShortRoute(
  route: RoomWorkspaceProps['viewModel']['transportHealth']['selfRoute'],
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

export function RoomWorkspace({
  bridge,
  session,
  viewModel,
  stage,
  voiceEngine,
  voiceState,
  shareLinks,
  streamChatStatus = 'idle',
  onLeaveRoom,
  onForceRelayFallback,
  onApplyNetworkConfig,
  onRefreshTelemetry,
}: RoomWorkspaceProps) {
  const { t } = useI18n();

  const dockWidthPx = usePreferencesStore((s) => s.dockWidthPx);
  const zenMode = usePreferencesStore((s) => s.zenMode);
  const aspectFitMode = usePreferencesStore((s) => s.aspectFitMode);
  const autoCellularDataSaver = usePreferencesStore((s) => s.autoCellularDataSaver);
  const setDockWidthPx = usePreferencesStore((s) => s.setDockWidthPx);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  const [viewport, setViewport] = useState<ViewportMetrics>(() => bridge.getViewportMetrics());
  const [lifecycleState, setLifecycleState] = useState<PlatformLifecycleState>(() =>
    bridge.getLifecycleState()
  );
  const [networkInfo, setNetworkInfo] = useState<NetworkSaveDataInfo>(() =>
    bridge.getNetworkInfo()
  );

  const [desktopTab, setDesktopTab] = useState<DesktopDockTab>('chat');
  const [desktopOptionsSubTab, setDesktopOptionsSubTab] = useState<'options' | 'network'>('options');
  const [mobileTab, setMobileTab] = useState<MobileDeckTab>('chat');
  const [mobileVerticalExpanded, setMobileVerticalExpanded] = useState(false);
  const [landscapeChatOpen, setLandscapeChatOpen] = useState(false);

  const [inspectorDrawerOpen, setInspectorDrawerOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteUrl, setPasteUrl] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const workspaceRootRef = useRef<HTMLDivElement>(null);
  const resizingRef = useRef(false);
  const pasteFileInputRef = useRef<HTMLInputElement>(null);

  // Subscribe to PlatformBridge viewport, lifecycle, and network saveData events
  useEffect(() => {
    const unsubViewport = bridge.onViewportChange(setViewport);
    const unsubLifecycle = bridge.onLifecycleChange(setLifecycleState);
    const unsubNetwork = bridge.onNetworkInfoChange(setNetworkInfo);
    return () => {
      unsubViewport();
      unsubLifecycle();
      unsubNetwork();
    };
  }, [bridge]);

  // Track DOM fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Keyboard shortcut: T toggles Zen Mode
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;

      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 't' || e.key === 'T' || e.code === 'KeyT')) {
        e.preventDefault();
        updatePreferences({ zenMode: !usePreferencesStore.getState().zenMode });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [updatePreferences]);

  // Telegram BackButton integration: close open modals/drawers first, else leave room
  useEffect(() => {
    return bridge.setBackButton(true, () => {
      if (inspectorDrawerOpen) {
        setInspectorDrawerOpen(false);
      } else if (inviteOpen) {
        setInviteOpen(false);
      } else if (pasteModalOpen) {
        setPasteModalOpen(false);
      } else {
        void onLeaveRoom();
      }
    });
  }, [bridge, inspectorDrawerOpen, inviteOpen, pasteModalOpen, onLeaveRoom]);

  const handleToggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement || viewport.isFullscreen) {
      await bridge.exitFullscreen();
    } else {
      await bridge.requestFullscreen(workspaceRootRef.current);
    }
  }, [bridge, viewport.isFullscreen]);

  // Posture classification
  const posture: 'desktop' | 'mobile-portrait' | 'mobile-landscape' = useMemo(() => {
    if (viewport.width >= 960) return 'desktop';
    return viewport.isLandscape ? 'mobile-landscape' : 'mobile-portrait';
  }, [viewport.width, viewport.isLandscape]);

  const dataSaverActive =
    autoCellularDataSaver && (networkInfo.saveData || networkInfo.isMeteredLikely);

  const snapshot = viewModel.snapshot;
  const currentMedia = snapshot?.playback.media ?? null;
  const participants = snapshot?.participants ?? [];
  const queueCount = snapshot?.queue.length ?? 0;
  const pendingKnockCount = snapshot?.pendingKnocks.length ?? 0;
  const isPrivileged = viewModel.localRole === 'host' || viewModel.localRole === 'co-host';

  const invitePayload: RoomInvitePayload | null =
    viewModel.roomId && viewModel.roomSecret
      ? { roomId: viewModel.roomId, roomSecret: viewModel.roomSecret }
      : null;

  // Dock drag resize handler (desktop)
  const handleResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizingRef.current = true;
  };

  const handleResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!resizingRef.current) return;
    const nextWidth = window.innerWidth - e.clientX;
    setDockWidthPx(nextWidth);
  };

  const handleResizePointerUp = () => {
    resizingRef.current = false;
  };

  // Paste URL modal submit
  const resolvedPastePreview = useMemo(() => {
    const trimmed = pasteUrl.trim();
    return trimmed ? resolveMediaInput(trimmed) : null;
  }, [pasteUrl]);

  const handleLoadPastedMedia = async (e: FormEvent, addToQueueOnly = false) => {
    e.preventDefault();
    setPasteError(null);
    const parsed = resolveMediaInput(pasteUrl);
    if (!parsed) {
      setPasteError(t('launch.unsupportedLink'));
      return;
    }
    let enriched = parsed;
    const plugin = getProviderById(parsed.providerId);
    if (plugin?.fetchMetadata) {
      try {
        const meta = await plugin.fetchMetadata(parsed);
        enriched = {
          ...parsed,
          title: meta.title ?? parsed.title,
          thumbnailUrl: meta.thumbnailUrl ?? parsed.thumbnailUrl,
          durationSeconds: meta.durationSeconds ?? parsed.durationSeconds,
        };
      } catch {
        // Fallback to URL title
      }
    }
    setPasteUrl('');
    setPasteModalOpen(false);
    if (addToQueueOnly && currentMedia) {
      await session.dispatchAction({ type: 'queueAdd', media: enriched, playNext: false });
    } else {
      await session.dispatchAction({ type: 'loadMedia', media: enriched, autoplay: true });
    }
  };

  // Quick voice join/mute handler for bottom bar & mobile 34px strip
  const handleQuickMicAction = async () => {
    bridge.triggerHaptic('selection');
    if (!voiceState.joined) {
      await voiceEngine.unlockAudioContext();
      const stream = await voiceEngine.joinVoice(false);
      if (stream) {
        session.reportLocalVoiceState(true, false, false);
      }
      return;
    }
    const nextMuted = !voiceState.localMuted;
    voiceEngine.setLocalMuted(nextMuted);
    session.reportLocalVoiceState(true, !nextMuted && voiceState.isLocalSpeaking, nextMuted);
  };

  // Special gatekeeper screens (knocking, kicked, banned)
  if (
    viewModel.connectionStatus === 'knocking' ||
    viewModel.connectionStatus === 'kicked' ||
    viewModel.connectionStatus === 'banned'
  ) {
    const titleKey =
      viewModel.connectionStatus === 'knocking'
        ? 'room.knockingTitle'
        : viewModel.connectionStatus === 'kicked'
          ? 'room.kickedTitle'
          : 'room.bannedTitle';
    const descKey =
      viewModel.connectionStatus === 'knocking'
        ? 'room.knockingDesc'
        : viewModel.connectionStatus === 'kicked'
          ? 'room.kickedDesc'
          : 'room.bannedDesc';

    return (
      <div className="h-full w-full flex items-center justify-center p-6 bg-[var(--kadr-bg-canvas)] text-[var(--kadr-text-primary)] kadr-safe-top kadr-safe-bottom">
        <div className="w-full max-w-sm rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-5 text-center space-y-3">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[var(--kadr-bg-elevated)] border border-[var(--kadr-border-hairline)]">
            <KadrMarkIcon size={20} />
          </div>
          <h1 className="text-sm font-semibold">{t(titleKey)}</h1>
          <p className="text-xs text-[var(--kadr-text-secondary)] leading-relaxed">{t(descKey)}</p>
          <div className="pt-1">
            <KadrButton variant="secondary" size="sm" onClick={() => void onLeaveRoom()}>
              {t('room.returnToLauncher')}
            </KadrButton>
          </div>
        </div>
      </div>
    );
  }

  const activeSpeakers = participants.filter(
    (p) =>
      (p.peerId === viewModel.localPeerId ? voiceState.isLocalSpeaking : p.isSpeaking) ||
      p.isInVoice
  );
  const driftMs = viewModel.diagnostics.driftMs;
  const absDrift = Math.abs(driftMs);
  const syncDotColor =
    absDrift < 120
      ? 'var(--kadr-status-ok)'
      : absDrift < 600
        ? 'var(--kadr-status-warn)'
        : 'var(--kadr-status-danger)';
  const providerToken = currentMedia ? PROVIDER_BRAND_TOKENS[currentMedia.providerId] : null;
  const isVerticalMedia =
    currentMedia?.aspectHint === '9:16' || aspectFitMode === 'vertical-stage';

  // Mobile portrait visualViewport-resilient container height
  const mobilePortraitStyle =
    posture === 'mobile-portrait'
      ? {
          height:
            viewport.isKeyboardOpen && viewport.visualViewportHeight > 220
              ? `${viewport.visualViewportHeight}px`
              : 'var(--tg-viewport-stable-height, 100dvh)',
        }
      : undefined;

  return (
    <div
      ref={workspaceRootRef}
      style={mobilePortraitStyle}
      className="relative w-full h-full bg-[var(--kadr-bg-canvas)] text-[var(--kadr-text-primary)] overflow-hidden flex flex-col"
    >
      {/* Reconnecting / Connecting subtle top status strip */}
      {viewModel.connectionStatus === 'connecting' ||
      viewModel.connectionStatus === 'reconnecting' ? (
        <div className="shrink-0 z-40 bg-[var(--kadr-bg-panel)] border-b border-[var(--kadr-border-hairline)] px-3 py-1 text-center text-[11px] text-[var(--kadr-status-warn)]">
          {viewModel.connectionStatus === 'connecting'
            ? t('room.connectingTitle')
            : t('room.reconnectingTitle')}
        </div>
      ) : null}

      {/* =====================================================================
          POSTURE 1: DESKTOP & TABLET LANDSCAPE (>= 960px) — Asymmetric Theater
         ===================================================================== */}
      {posture === 'desktop' ? (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Stage (76%-82% default, 100% in Zen Mode) */}
          <div className="flex-1 min-w-0 h-full relative">
            <VideoStage
              bridge={bridge}
              session={session}
              viewModel={viewModel}
              stage={stage}
              posture="desktop"
              lifecycleState={lifecycleState}
              dataSaverActive={dataSaverActive}
              isFullscreen={isFullscreen}
              onToggleFullscreen={() => void handleToggleFullscreen()}
              onOpenTelemetry={() => setInspectorDrawerOpen(true)}
              onOpenInvite={() => setInviteOpen(true)}
              onOpenPasteLink={() => setPasteModalOpen(true)}
              onOpenCountdownModal={() => {
                updatePreferences({ zenMode: false });
                setDesktopTab('options');
                setDesktopOptionsSubTab('options');
              }}
            />
          </div>

          {/* Draggable Resize Handle + Collapsible Right Dock */}
          {!zenMode ? (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={t('a11y.resizeDock')}
                onPointerDown={handleResizePointerDown}
                onPointerMove={handleResizePointerMove}
                onPointerUp={handleResizePointerUp}
                onPointerCancel={handleResizePointerUp}
                className="w-1 shrink-0 bg-[var(--kadr-border-hairline)] hover:bg-[var(--kadr-accent)] cursor-col-resize kadr-transition-fast"
              />

              <aside
                style={{ width: `${dockWidthPx}px` }}
                className="shrink-0 h-full flex flex-col bg-[var(--kadr-bg-panel)] overflow-hidden"
              >
                {/* Dock Header Chrome */}
                <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--kadr-border-hairline)]">
                  <div className="flex items-center gap-2 min-w-0">
                    <KadrMarkIcon size={17} className="shrink-0" />
                    <span className="tabular-nums text-xs font-semibold text-[var(--kadr-text-primary)] truncate">
                      {viewModel.roomId ?? t('common.appName')}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <KadrButton
                      size="xs"
                      variant="secondary"
                      onClick={() => setInviteOpen(true)}
                      aria-label={t('a11y.openInvite')}
                    >
                      <ShareIcon size={12} />
                      <span>{t('room.invite')}</span>
                    </KadrButton>
                    <button
                      type="button"
                      onClick={() => void onLeaveRoom()}
                      title={t('room.leaveRoom')}
                      aria-label={t('a11y.leaveRoom')}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-status-danger)] hover:bg-[var(--kadr-bg-elevated)] cursor-pointer kadr-transition-fast"
                    >
                      <LogOutIcon size={14} />
                    </button>
                  </div>
                </div>

                {/* Dock Primary Segmented Tabs */}
                <div className="shrink-0 grid grid-cols-4 border-b border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-canvas)]">
                  {(
                    [
                      { id: 'chat', icon: ChatIcon, label: t('room.tabs.chat'), count: 0 },
                      { id: 'queue', icon: QueueIcon, label: t('room.tabs.queue'), count: queueCount },
                      {
                        id: 'people',
                        icon: UsersIcon,
                        label: t('room.tabs.people'),
                        count: participants.length,
                        alert: isPrivileged && pendingKnockCount > 0,
                      },
                      { id: 'options', icon: SlidersIcon, label: t('room.tabs.options'), count: 0 },
                    ] as const
                  ).map((tab) => {
                    const Icon = tab.icon;
                    const active = desktopTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDesktopTab(tab.id)}
                        className={`relative flex flex-col items-center justify-center gap-0.5 py-2 px-1 text-[10px] font-medium border-b-2 kadr-transition-fast cursor-pointer min-w-0 ${
                          active
                            ? 'border-[var(--kadr-accent)] text-[var(--kadr-text-primary)] bg-[var(--kadr-bg-panel)]'
                            : 'border-transparent text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)]'
                        }`}
                      >
                        <div className="relative flex items-center gap-1">
                          <Icon size={13} />
                          {tab.count > 0 ? (
                            <span className="tabular-nums text-[10px] opacity-80">{tab.count}</span>
                          ) : null}
                          {'alert' in tab && tab.alert ? (
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--kadr-accent)]" />
                          ) : null}
                        </div>
                        <span className="truncate max-w-full">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Dock Active Panel Body */}
                <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                  {desktopTab === 'chat' ? (
                    <ChatPanel
                      bridge={bridge}
                      session={session}
                      viewModel={viewModel}
                      streamChatStatus={streamChatStatus}
                    />
                  ) : null}

                  {desktopTab === 'queue' ? (
                    <QueuePanel
                      bridge={bridge}
                      session={session}
                      viewModel={viewModel}
                      onPickLocalFile={(file) => stage.onSelectLocalFile(file, 'hash-match')}
                    />
                  ) : null}

                  {desktopTab === 'people' ? (
                    <VoicePeoplePanel
                      bridge={bridge}
                      session={session}
                      viewModel={viewModel}
                      voiceEngine={voiceEngine}
                      voiceState={voiceState}
                    />
                  ) : null}

                  {desktopTab === 'options' ? (
                    <div className="flex-1 min-h-0 flex flex-col">
                      <div className="shrink-0 px-3 pt-2">
                        <KadrSegmented
                          size="xs"
                          className="w-full"
                          value={desktopOptionsSubTab}
                          onChange={setDesktopOptionsSubTab}
                          options={[
                            { value: 'options', label: t('room.tabs.options') },
                            { value: 'network', label: t('room.tabs.network') },
                          ]}
                        />
                      </div>
                      <div className="flex-1 min-h-0 overflow-hidden">
                        {desktopOptionsSubTab === 'network' ? (
                          <ConnectionInspector
                            session={session}
                            viewModel={viewModel}
                            playerTelemetry={stage.telemetry}
                            onForceRelayFallback={onForceRelayFallback}
                            onRefreshTelemetry={onRefreshTelemetry}
                          />
                        ) : (
                          <OptionsMatrix
                            bridge={bridge}
                            session={session}
                            viewModel={viewModel}
                            stage={stage}
                            onApplyNetworkConfig={onApplyNetworkConfig}
                          />
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Slim Pinned Bottom Voice / Mic / PTT Bar */}
                <div className="shrink-0 h-11 px-2.5 border-t border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-canvas)] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{
                        backgroundColor: voiceState.joined
                          ? voiceState.isLocalSpeaking
                            ? 'var(--kadr-voice-ring)'
                            : voiceState.localMuted
                              ? 'var(--kadr-text-muted)'
                              : 'var(--kadr-status-ok)'
                          : 'var(--kadr-border-strong)',
                      }}
                    />
                    <span className="text-[11px] text-[var(--kadr-text-secondary)] truncate">
                      {voiceState.joined
                        ? voiceState.localMuted
                          ? t('voice.muted')
                          : voiceState.isLocalSpeaking
                            ? t('voice.speaking')
                            : t('voice.inVoice')
                        : t('voice.notInVoice')}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {voiceState.joined && voiceState.inputMode === 'ptt' ? (
                      <button
                        type="button"
                        onPointerDown={() => voiceEngine.setPttPressed(true)}
                        onPointerUp={() => voiceEngine.setPttPressed(false)}
                        onPointerLeave={() => voiceState.pttPressed && voiceEngine.setPttPressed(false)}
                        onPointerCancel={() => voiceEngine.setPttPressed(false)}
                        aria-label={t('a11y.pttButton')}
                        className={`h-7 px-2.5 rounded text-[11px] font-medium border select-none touch-none cursor-pointer kadr-transition-fast ${
                          voiceState.pttPressed
                            ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] border-transparent'
                            : 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)] border-[var(--kadr-border-strong)]'
                        }`}
                      >
                        {voiceState.pttPressed ? t('voice.pttHolding') : t('voice.modePtt')}
                      </button>
                    ) : null}

                    <KadrButton
                      size="xs"
                      variant={
                        voiceState.joined && !voiceState.localMuted ? 'primary' : 'secondary'
                      }
                      onClick={() => void handleQuickMicAction()}
                      aria-label={t('a11y.micToggle')}
                    >
                      {!voiceState.joined || voiceState.localMuted ? (
                        <MicOffIcon size={13} />
                      ) : (
                        <MicIcon size={13} />
                      )}
                      <span>
                        {!voiceState.joined
                          ? t('voice.joinVoice')
                          : voiceState.localMuted
                            ? t('voice.unmuteMic')
                            : t('voice.muteMic')}
                      </span>
                    </KadrButton>
                  </div>
                </div>
              </aside>
            </>
          ) : null}
        </div>
      ) : null}

      {/* =====================================================================
          POSTURE 2: MOBILE PORTRAIT & TELEGRAM MINI APP (< 960px portrait)
         ===================================================================== */}
      {posture === 'mobile-portrait' ? (
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden kadr-safe-top">
          {/* Pinned Edge-to-Edge Top 16:9 Stage (or compact capped 9:16 stage) */}
          <div
            className={`relative w-full shrink-0 bg-black ${
              isVerticalMedia
                ? mobileVerticalExpanded
                  ? 'h-[58dvh]'
                  : 'h-[36dvh]'
                : 'aspect-video max-h-[40dvh]'
            }`}
          >
            <VideoStage
              bridge={bridge}
              session={session}
              viewModel={viewModel}
              stage={stage}
              posture="mobile-portrait"
              lifecycleState={lifecycleState}
              dataSaverActive={dataSaverActive}
              isFullscreen={isFullscreen}
              onToggleFullscreen={() => void handleToggleFullscreen()}
              onOpenTelemetry={() => setInspectorDrawerOpen(true)}
              onOpenInvite={() => setInviteOpen(true)}
              onOpenPasteLink={() => setPasteModalOpen(true)}
            />
            {isVerticalMedia ? (
              <button
                type="button"
                onClick={() => setMobileVerticalExpanded((v) => !v)}
                className="absolute bottom-2 right-2 z-25 h-6 px-2 rounded-full bg-black/75 border border-white/20 text-[10px] text-white cursor-pointer"
              >
                {mobileVerticalExpanded ? t('common.collapse') : t('common.expand')}
              </button>
            ) : null}
          </div>

          {/* 34px Tactile Telemetry & Action Strip immediately beneath video */}
          <div className="relative h-[34px] shrink-0 flex items-center justify-between gap-1.5 px-2 bg-[var(--kadr-bg-panel)] border-y border-[var(--kadr-border-hairline)]">
            {/* 2px micro provider brand bar on left edge */}
            {providerToken ? (
              <span
                aria-hidden="true"
                className="absolute left-0 top-0 bottom-0 w-[2px]"
                style={{ backgroundColor: providerToken.oklch }}
              />
            ) : null}

            {/* Left: Provider Micro Icon + Active Speaker Avatars + Sync Pill */}
            <div className="flex items-center gap-1.5 min-w-0">
              {currentMedia ? (
                <ProviderBrandIcon
                  providerId={currentMedia.providerId}
                  size={13}
                  className="shrink-0 ml-0.5"
                />
              ) : (
                <KadrMarkIcon size={13} className="shrink-0 ml-0.5" />
              )}

              {activeSpeakers.length > 0 ? (
                <div className="flex items-center -space-x-1 shrink-0">
                  {activeSpeakers.slice(0, 3).map((peer) => {
                    const speaking =
                      peer.peerId === viewModel.localPeerId
                        ? voiceState.isLocalSpeaking
                        : peer.isSpeaking;
                    return (
                      <KadrAvatar
                        key={peer.peerId}
                        name={peer.displayName}
                        hue={peer.avatarHue}
                        avatarUrl={peer.avatarUrl}
                        size="xs"
                        speaking={speaking}
                      />
                    );
                  })}
                </div>
              ) : null}

              {/* Real Telemetry Sync Pill -> opens ConnectionInspector */}
              <button
                type="button"
                onClick={() => setInspectorDrawerOpen(true)}
                aria-label={t('a11y.openTelemetry')}
                className="inline-flex items-center gap-1 h-6 px-2 rounded-full bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-[10px] text-[var(--kadr-text-primary)] cursor-pointer shrink-0"
              >
                <span
                  className="h-1.5 w-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: syncDotColor }}
                />
                <span className="tabular-nums">{formatSignedMs(driftMs)}</span>
                <span className="text-[var(--kadr-text-muted)]">·</span>
                <span className="text-[var(--kadr-text-secondary)]">
                  {getShortRoute(
                    viewModel.transportHealth.selfRoute,
                    t('chat.transportNostr'),
                    t('chat.transportLocal')
                  )}
                </span>
              </button>
            </div>

            {/* Right: Quick Paste Link + Invite + Mic/PTT Toggle + Leave */}
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setPasteModalOpen(true)}
                aria-label={t('room.openPasteBar')}
                title={t('room.pasteLink')}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] hover:bg-[var(--kadr-bg-elevated)] cursor-pointer"
              >
                <LinkIcon size={13} />
              </button>
              <button
                type="button"
                onClick={() => setInviteOpen(true)}
                aria-label={t('a11y.openInvite')}
                title={t('room.invite')}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] hover:bg-[var(--kadr-bg-elevated)] cursor-pointer"
              >
                <ShareIcon size={13} />
              </button>

              {voiceState.joined && voiceState.inputMode === 'ptt' ? (
                <button
                  type="button"
                  onPointerDown={() => {
                    bridge.triggerHaptic('medium');
                    voiceEngine.setPttPressed(true);
                  }}
                  onPointerUp={() => voiceEngine.setPttPressed(false)}
                  onPointerCancel={() => voiceEngine.setPttPressed(false)}
                  aria-label={t('a11y.pttButton')}
                  className={`inline-flex items-center gap-1 h-6 px-2 rounded text-[10px] font-medium touch-none select-none cursor-pointer ${
                    voiceState.pttPressed
                      ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)]'
                      : 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)] border border-[var(--kadr-border-strong)]'
                  }`}
                >
                  <MicIcon size={11} />
                  <span>{t('voice.modePtt')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleQuickMicAction()}
                  aria-label={t('a11y.micToggle')}
                  className={`inline-flex h-6 w-6 items-center justify-center rounded cursor-pointer ${
                    voiceState.joined && !voiceState.localMuted
                      ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)]'
                      : 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-secondary)]'
                  }`}
                >
                  {voiceState.joined && !voiceState.localMuted ? (
                    <MicIcon size={12} />
                  ) : (
                    <MicOffIcon size={12} />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => void onLeaveRoom()}
                aria-label={t('a11y.leaveRoom')}
                title={t('room.leaveRoom')}
                className="inline-flex h-6 w-6 items-center justify-center rounded text-[var(--kadr-text-muted)] hover:text-[var(--kadr-status-danger)] cursor-pointer"
              >
                <LogOutIcon size={13} />
              </button>
            </div>
          </div>

          {/* Bottom Deck Tabs (Chat | Queue | People | Options) */}
          <div className="shrink-0 grid grid-cols-4 border-b border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-panel)]">
            {(
              [
                { id: 'chat', label: t('room.tabs.chat'), count: 0 },
                { id: 'queue', label: t('room.tabs.queue'), count: queueCount },
                { id: 'people', label: t('room.tabs.people'), count: participants.length },
                { id: 'options', label: t('room.tabs.options'), count: 0 },
              ] as const
            ).map((tab) => {
              const active = mobileTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMobileTab(tab.id)}
                  className={`h-8 px-1 flex items-center justify-center gap-1 text-[11px] font-medium border-b-2 kadr-transition-fast cursor-pointer min-w-0 ${
                    active
                      ? 'border-[var(--kadr-accent)] text-[var(--kadr-text-primary)]'
                      : 'border-transparent text-[var(--kadr-text-secondary)]'
                  }`}
                >
                  <span className="truncate">{tab.label}</span>
                  {tab.count > 0 ? (
                    <span className="tabular-nums text-[10px] opacity-75">{tab.count}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {/* visualViewport-resilient Scrollable Bottom Deck */}
          <div className="flex-1 min-h-0 overflow-hidden bg-[var(--kadr-bg-panel)] kadr-safe-bottom">
            {mobileTab === 'chat' ? (
              <ChatPanel
                bridge={bridge}
                session={session}
                viewModel={viewModel}
                streamChatStatus={streamChatStatus}
                compactMobile
              />
            ) : null}
            {mobileTab === 'queue' ? (
              <QueuePanel
                bridge={bridge}
                session={session}
                viewModel={viewModel}
                onPickLocalFile={(file) => stage.onSelectLocalFile(file, 'hash-match')}
              />
            ) : null}
            {mobileTab === 'people' ? (
              <VoicePeoplePanel
                bridge={bridge}
                session={session}
                viewModel={viewModel}
                voiceEngine={voiceEngine}
                voiceState={voiceState}
              />
            ) : null}
            {mobileTab === 'options' ? (
              <OptionsMatrix
                bridge={bridge}
                session={session}
                viewModel={viewModel}
                stage={stage}
                onApplyNetworkConfig={onApplyNetworkConfig}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {/* =====================================================================
          POSTURE 3: MOBILE LANDSCAPE (100vw x 100dvh Immersive + Edge PTT + 280px Chat Drawer)
         ===================================================================== */}
      {posture === 'mobile-landscape' ? (
        <div className="relative w-screen h-[100dvh] overflow-hidden bg-black">
          <VideoStage
            bridge={bridge}
            session={session}
            viewModel={viewModel}
            stage={stage}
            posture="mobile-landscape"
            lifecycleState={lifecycleState}
            dataSaverActive={dataSaverActive}
            isFullscreen={isFullscreen}
            onToggleFullscreen={() => void handleToggleFullscreen()}
            onOpenTelemetry={() => setInspectorDrawerOpen(true)}
            onOpenInvite={() => setInviteOpen(true)}
            onOpenPasteLink={() => setPasteModalOpen(true)}
            onToggleLandscapeChat={() => setLandscapeChatOpen((v) => !v)}
            landscapeChatOpen={landscapeChatOpen}
          />

          {/* Thumb-Accessible Edge PTT Hold Button */}
          {voiceState.joined ? (
            <button
              type="button"
              onPointerDown={() => {
                bridge.triggerHaptic('medium');
                if (voiceState.inputMode === 'ptt') {
                  voiceEngine.setPttPressed(true);
                } else {
                  void handleQuickMicAction();
                }
              }}
              onPointerUp={() => {
                if (voiceState.inputMode === 'ptt') {
                  voiceEngine.setPttPressed(false);
                }
              }}
              onPointerCancel={() => {
                if (voiceState.inputMode === 'ptt') {
                  voiceEngine.setPttPressed(false);
                }
              }}
              aria-label={t('a11y.pttButton')}
              className={`absolute left-3 top-1/2 -translate-y-1/2 z-30 h-12 w-12 rounded-full border flex items-center justify-center touch-none select-none cursor-pointer kadr-transition-fast ${
                voiceState.pttPressed || voiceState.isLocalSpeaking
                  ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] border-transparent scale-105'
                  : 'bg-black/72 text-white border-white/25'
              }`}
            >
              {voiceState.localMuted && voiceState.inputMode !== 'ptt' ? (
                <MicOffIcon size={18} />
              ) : (
                <MicIcon size={18} />
              )}
            </button>
          ) : null}

          {/* Optional 280px Translucent Right-Hand Chat Drawer (never pauses playback) */}
          {landscapeChatOpen ? (
            <aside className="absolute top-0 right-0 bottom-0 z-35 w-[280px] bg-[var(--kadr-bg-overlay)] backdrop-blur-md border-l border-white/15 flex flex-col">
              <div className="shrink-0 flex items-center justify-between px-3 py-2 border-b border-white/10">
                <span className="text-xs font-semibold text-white">{t('room.tabs.chat')}</span>
                <button
                  type="button"
                  onClick={() => setLandscapeChatOpen(false)}
                  aria-label={t('common.close')}
                  className="p-1 text-white/80 hover:text-white cursor-pointer"
                >
                  <CloseIcon size={14} />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                <ChatPanel
                  bridge={bridge}
                  session={session}
                  viewModel={viewModel}
                  streamChatStatus={streamChatStatus}
                  compactMobile
                />
              </div>
            </aside>
          ) : null}
        </div>
      ) : null}

      {/* =====================================================================
          SLIDE-OVER CONNECTION INSPECTOR DRAWER (triggered from sync pill)
         ===================================================================== */}
      {inspectorDrawerOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('telemetry.title')}
          className="fixed inset-0 z-50 flex justify-end bg-black/55"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setInspectorDrawerOpen(false);
          }}
        >
          <div className="w-full max-w-[380px] h-full border-l border-[var(--kadr-border-strong)] bg-[var(--kadr-bg-panel)] shadow-2xl">
            <ConnectionInspector
              session={session}
              viewModel={viewModel}
              playerTelemetry={stage.telemetry}
              onForceRelayFallback={onForceRelayFallback}
              onRefreshTelemetry={onRefreshTelemetry}
              onClose={() => setInspectorDrawerOpen(false)}
            />
          </div>
        </div>
      ) : null}

      {/* =====================================================================
          QUICK PASTE MEDIA URL / LOCAL FILE / TAB SHARE MODAL
         ===================================================================== */}
      <KadrModal
        open={pasteModalOpen}
        onClose={() => setPasteModalOpen(false)}
        title={t('room.openPasteBar')}
      >
        <form onSubmit={(e) => void handleLoadPastedMedia(e, false)} className="space-y-3">
          <div className="space-y-1.5">
            <input
              type="text"
              autoFocus
              value={pasteUrl}
              onChange={(e) => {
                setPasteUrl(e.target.value);
                setPasteError(null);
              }}
              placeholder={t('launch.inputPlaceholder')}
              className="w-full h-9 px-3 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)] placeholder:text-[var(--kadr-text-muted)] focus:outline-none focus:border-[var(--kadr-accent)]"
            />

            {resolvedPastePreview ? (
              <div className="flex items-center gap-2 text-xs text-[var(--kadr-text-secondary)]">
                <ProviderBrandIcon providerId={resolvedPastePreview.providerId} size={13} />
                <span className="font-medium text-[var(--kadr-text-primary)]">
                  {PROVIDER_BRAND_TOKENS[resolvedPastePreview.providerId]?.label ??
                    resolvedPastePreview.providerId}
                </span>
                <span className="truncate">{resolvedPastePreview.sourceId}</span>
              </div>
            ) : null}

            {pasteError ? (
              <div className="text-xs text-[var(--kadr-status-danger)]">{pasteError}</div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-1.5">
              <input
                ref={pasteFileInputRef}
                type="file"
                accept="video/*,audio/*,.mkv,.webm,.mp4"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setPasteModalOpen(false);
                    void stage.onSelectLocalFile(file, 'hash-match');
                  }
                  e.target.value = '';
                }}
              />
              <KadrButton
                size="xs"
                variant="secondary"
                onClick={() => pasteFileInputRef.current?.click()}
              >
                <FileVideoIcon size={12} />
                <span>{t('launch.pickFile')}</span>
              </KadrButton>
              {bridge.supportsDisplayCapture() && isPrivileged ? (
                <KadrButton
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    setPasteModalOpen(false);
                    void stage.onStartTabCapture();
                  }}
                >
                  <ScreenShareIcon size={12} />
                  <span>{t('launch.shareTab')}</span>
                </KadrButton>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5">
              {currentMedia ? (
                <KadrButton
                  size="sm"
                  variant="secondary"
                  disabled={!pasteUrl.trim()}
                  onClick={(e) => void handleLoadPastedMedia(e, true)}
                >
                  {t('queue.addToQueue')}
                </KadrButton>
              ) : null}
              <KadrButton
                type="submit"
                size="sm"
                variant="primary"
                disabled={!pasteUrl.trim()}
              >
                {t('room.loadUrl')}
              </KadrButton>
            </div>
          </div>
        </form>
      </KadrModal>

      {/* =====================================================================
          INVITE MODAL (Web #k= + TMA ?startapp= with byte/charset badge)
         ===================================================================== */}
      <InviteModal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        bridge={bridge}
        invite={invitePayload}
        shareLinks={shareLinks}
      />
    </div>
  );
}
