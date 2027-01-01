import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PRODUCT_NAME, type AppLocale } from '../config';
import { I18nProvider, useI18n } from '../i18n';
import type { RecentRoomRecord } from '../platform/storage';
import type { PeerIdentity, RoomInvitePayload } from '../platform/types';
import {
  createLocalFileMediaRef,
  createTabShareMediaRef,
} from '../providers/local-file';
import { getProviderById } from '../providers/registry';
import type { ParsedMediaRef } from '../providers/types';
import {
  createRoomSessionController,
  type ReplicatedRoomSnapshot,
  type RoomSessionController,
  type RoomSessionViewModel,
} from '../sync';
import { ThemeProvider } from '../theme';
import { createTransportBus, type TransportBus } from '../transport';
import {
  KadrErrorBoundary,
  KadrMarkIcon,
  LaunchConsole,
  RoomWorkspace,
  type LaunchRoomPayload,
} from '../ui';
import {
  createVoiceEngine,
  type VoiceEngine,
  type VoiceEngineState,
} from '../voice';
import {
  bootstrapApp,
  buildShareLinksForPreferences,
  joinExistingRoom,
  openNewRoom,
  updateRecentRoomMetadata,
  type AppBootstrapContext,
} from './bootstrap';
import {
  resolveEffectiveLocale,
  usePreferencesStore,
} from './preferences-store';
import type { AppRoute } from './router';
import {
  useStageMedia,
  type PendingLocalFileLaunch,
} from './useStageMedia';

interface AppRuntime {
  readonly ctx: AppBootstrapContext;
  readonly transport: TransportBus;
  readonly voiceEngine: VoiceEngine;
  readonly session: RoomSessionController;
}

interface PendingLaunchMeta {
  readonly governancePreset: LaunchRoomPayload['governancePreset'];
  readonly resolvedInitialMedia?: ParsedMediaRef;
  readonly startCountdown?: boolean;
}

function detectIdentityLocale(
  identity: PeerIdentity,
  fallback: AppLocale
): AppLocale {
  const lang = identity.languageCode?.trim().toLowerCase();
  if (lang?.startsWith('ru')) return 'ru';
  if (lang?.startsWith('en')) return 'en';
  return fallback;
}

function BootstrapLoadingFrame() {
  return (
    <main
      className="flex h-full w-full items-center justify-center bg-[#0A0A0C] text-[#F4F4F6]"
      aria-busy="true"
    >
      <div className="flex items-center gap-3 rounded-lg border border-white/[0.08] bg-[#121216] px-5 py-3">
        <KadrMarkIcon size={20} />
        <span className="text-sm font-semibold tracking-tight">{PRODUCT_NAME}</span>
        <span className="h-2 w-2 rounded-full bg-[var(--kadr-accent)] animate-pulse" />
      </div>
    </main>
  );
}

function BootstrapErrorFrame({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  const { t } = useI18n();
  return (
    <main className="flex h-full w-full items-center justify-center bg-[#0A0A0C] p-6 text-[#F4F4F6]">
      <div className="w-full max-w-sm space-y-3 rounded-xl border border-white/[0.12] bg-[#121216] p-5">
        <div className="flex items-center gap-2.5">
          <KadrMarkIcon size={18} />
          <span className="text-sm font-semibold tracking-tight">{PRODUCT_NAME}</span>
        </div>
        <div className="text-sm font-semibold text-[#F87171]">
          {t('errors.generic')}
        </div>
        <p className="break-words rounded border border-white/[0.08] bg-[#0A0A0C] p-2.5 font-mono text-xs text-[#A1A1AA]">
          {message || t('errors.generic')}
        </p>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex cursor-pointer items-center justify-center rounded-md bg-[#E11D48] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#BE123C]"
          >
            {t('common.retry')}
          </button>
        </div>
      </div>
    </main>
  );
}

interface AppShellProps {
  readonly runtime: AppRuntime;
  readonly identity: PeerIdentity;
  readonly onIdentityChange: (next: PeerIdentity) => void;
}

function AppShell({ runtime, identity, onIdentityChange }: AppShellProps) {
  const { ctx, transport, voiceEngine, session } = runtime;
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;

  const bluetoothAudioOffsetMs = usePreferencesStore((s) => s.bluetoothAudioOffsetMs);
  const driftStrictness = usePreferencesStore((s) => s.driftStrictness);
  const voiceInputMode = usePreferencesStore((s) => s.voiceInputMode);
  const pttKeybind = usePreferencesStore((s) => s.pttKeybind);
  const vadThresholdDb = usePreferencesStore((s) => s.vadThresholdDb);
  const voiceProcessing = usePreferencesStore((s) => s.voiceProcessing);
  const autoDucking = usePreferencesStore((s) => s.autoDucking);
  const tmaBotUsername = usePreferencesStore((s) => s.tmaBotUsername);
  const tmaAppShortName = usePreferencesStore((s) => s.tmaAppShortName);
  const updateNetworkConfig = usePreferencesStore((s) => s.updateNetworkConfig);

  const [route, setRoute] = useState<AppRoute>(() => ctx.router.getRoute());
  const [recentRooms, setRecentRooms] = useState<readonly RecentRoomRecord[]>(
    () => ctx.initialRecentRooms
  );
  const [viewModel, setViewModel] = useState<RoomSessionViewModel>(() =>
    session.getViewModel()
  );
  const [voiceState, setVoiceState] = useState<VoiceEngineState>(() =>
    voiceEngine.getState()
  );
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [pendingLocalFile, setPendingLocalFile] = useState<PendingLocalFileLaunch | null>(null);
  const [pendingTabCapture, setPendingTabCapture] = useState(false);

  const pendingLaunchRef = useRef<PendingLaunchMeta | null>(null);
  const activeRoomKeyRef = useRef<string | null>(null);
  const lastVoiceStreamRef = useRef<MediaStream | null>(null);
  const lastVoiceReportRef = useRef<{
    joined: boolean;
    speaking: boolean;
    muted: boolean;
  } | null>(null);
  const lastMetadataSignatureRef = useRef<string>('');
  const persistedHistoryIdsRef = useRef<Set<string>>(new Set());

  const refreshRecentRooms = useCallback(async () => {
    const list = await ctx.storage.listRecentRooms();
    setRecentRooms(list);
  }, [ctx.storage]);

  const detachAllRemoteVoicePeers = useCallback(() => {
    for (const peerId of Object.keys(voiceEngine.getState().peers)) {
      voiceEngine.detachRemoteVoiceStream(peerId);
    }
  }, [voiceEngine]);

  // Subscribe to Router, RoomSessionController, and VoiceEngine state
  useEffect(() => {
    setRoute(ctx.router.getRoute());
    const unsubRoute = ctx.router.subscribe(setRoute);
    const unsubSession = session.subscribe(setViewModel);
    const unsubVoice = voiceEngine.onStateChange((next) => {
      setVoiceState(next);

      const currentStream = next.joined ? voiceEngine.getLocalStream() : null;
      if (currentStream !== lastVoiceStreamRef.current) {
        lastVoiceStreamRef.current = currentStream;
        void transport.setLocalVoiceStream(currentStream);
      }

      const prevReport = lastVoiceReportRef.current;
      if (
        !prevReport ||
        prevReport.joined !== next.joined ||
        prevReport.speaking !== next.isLocalSpeaking ||
        prevReport.muted !== next.localMuted
      ) {
        lastVoiceReportRef.current = {
          joined: next.joined,
          speaking: next.isLocalSpeaking,
          muted: next.localMuted,
        };
        session.reportLocalVoiceState(next.joined, next.isLocalSpeaking, next.localMuted);
      }
    });

    return () => {
      unsubRoute();
      unsubSession();
      unsubVoice();
    };
  }, [ctx.router, session, voiceEngine, transport]);

  // Wire incoming WebRTC remote voice streams and peer disconnects into VoiceEngine
  useEffect(() => {
    const unsubRemote = transport.onRemoteMediaStream((peerId, stream, kind) => {
      if (kind === 'voice') {
        voiceEngine.attachRemoteVoiceStream(peerId, stream);
      }
    });
    const unsubLeave = transport.onPeerLeave((peerId) => {
      voiceEngine.detachRemoteVoiceStream(peerId);
    });
    return () => {
      unsubRemote();
      unsubLeave();
    };
  }, [transport, voiceEngine]);

  // Reflect remote participants' reported mic-mute state in VoiceEngine mixer
  useEffect(() => {
    const participants = viewModel.snapshot?.participants;
    if (!participants) return;
    for (const participant of participants) {
      if (participant.peerId !== viewModel.localPeerId) {
        voiceEngine.setRemotePeerMutedState(participant.peerId, participant.isVoiceMuted);
      }
    }
  }, [viewModel.snapshot?.participants, viewModel.localPeerId, voiceEngine]);

  // Push live Bluetooth audio offset & drift strictness into RoomSessionController
  useEffect(() => {
    session.setAudioOffsetMs(bluetoothAudioOffsetMs);
  }, [session, bluetoothAudioOffsetMs]);

  useEffect(() => {
    session.setDriftStrictness(driftStrictness);
  }, [session, driftStrictness]);

  // Keep VoiceEngine synced when store preferences change (e.g., resetToDefaults)
  useEffect(() => {
    const current = voiceEngine.getState();
    if (current.inputMode !== voiceInputMode) {
      voiceEngine.setInputMode(voiceInputMode);
    }
    if (current.pttKeybind !== pttKeybind) {
      voiceEngine.setPttKeybind(pttKeybind);
    }
    if (current.vadThresholdDb !== vadThresholdDb) {
      voiceEngine.setVadThresholdDb(vadThresholdDb);
    }
    if (
      current.processing.echoCancellation !== voiceProcessing.echoCancellation ||
      current.processing.noiseSuppression !== voiceProcessing.noiseSuppression ||
      current.processing.autoGainControl !== voiceProcessing.autoGainControl ||
      current.processing.opusDtxLowBandwidth !== voiceProcessing.opusDtxLowBandwidth
    ) {
      void voiceEngine.setAudioProcessing(voiceProcessing);
    }
    if (
      current.ducking.enabled !== autoDucking.enabled ||
      current.ducking.duckFloor !== autoDucking.duckFloor ||
      current.ducking.attackMs !== autoDucking.attackMs ||
      current.ducking.releaseMs !== autoDucking.releaseMs
    ) {
      voiceEngine.setAutoDuckingPrefs(autoDucking);
    }
  }, [
    voiceEngine,
    voiceInputMode,
    pttKeybind,
    vadThresholdDb,
    voiceProcessing,
    autoDucking,
  ]);

  // Synchronize route transitions with RoomSessionController lifecycle
  useEffect(() => {
    let cancelled = false;

    if (route.view === 'launcher') {
      if (activeRoomKeyRef.current !== null) {
        activeRoomKeyRef.current = null;
        lastMetadataSignatureRef.current = '';
        voiceEngine.leaveVoice();
        detachAllRemoteVoicePeers();
        lastVoiceStreamRef.current = null;
        lastVoiceReportRef.current = null;
        transport.disconnectStreamChat();
        void transport.setLocalVoiceStream(null);
        void transport.setLocalMediaStream(null);
        void session.leaveRoom().then(() => {
          if (!cancelled) {
            void refreshRecentRooms();
          }
        });
      }
      return () => {
        cancelled = true;
      };
    }

    const roomKey = `${route.invite.roomId}:${route.invite.roomSecret}`;
    if (activeRoomKeyRef.current === roomKey) {
      return () => {
        cancelled = true;
      };
    }
    if (activeRoomKeyRef.current !== null) {
      voiceEngine.leaveVoice();
      detachAllRemoteVoicePeers();
      lastVoiceStreamRef.current = null;
      lastVoiceReportRef.current = null;
      transport.disconnectStreamChat();
      void transport.setLocalVoiceStream(null);
      void transport.setLocalMediaStream(null);
    }
    activeRoomKeyRef.current = roomKey;
    lastMetadataSignatureRef.current = '';
    setErrorBanner(null);

    const enterRoom = async () => {
      try {
        if (route.isNewRoom) {
          const pending = pendingLaunchRef.current;
          pendingLaunchRef.current = null;

          await session.createRoom({
            roomId: route.invite.roomId,
            roomSecret: route.invite.roomSecret,
            governancePreset: pending?.governancePreset ?? 'cinema',
            initialMedia: pending?.resolvedInitialMedia,
          });

          if (!cancelled && pending?.startCountdown) {
            await session.dispatchAction({
              type: 'startCountdown',
              label: tRef.current('countdown.defaultLabel'),
              durationSeconds: 3,
            });
          }
        } else {
          await session.joinRoom(route.invite.roomId, route.invite.roomSecret);
          if (!cancelled) {
            await updateRecentRoomMetadata(ctx.storage, route.invite, {
              lastJoinedAt: Date.now(),
            });
            await refreshRecentRooms();
          }
        }
      } catch (err) {
        if (!cancelled) {
          activeRoomKeyRef.current = null;
          detachAllRemoteVoicePeers();
          setErrorBanner(
            err instanceof Error && err.message ? err.message : tRef.current('errors.generic')
          );
          ctx.router.navigateToLauncher({ replace: true });
        }
      }
    };

    void enterRoom();

    return () => {
      cancelled = true;
    };
  }, [
    route,
    session,
    transport,
    voiceEngine,
    detachAllRemoteVoicePeers,
    ctx.storage,
    ctx.router,
    refreshRecentRooms,
  ]);

  // Connect / disconnect Twitch IRC Stream Chat when active media is a Twitch channel
  const activeMedia = viewModel.snapshot?.playback.media ?? null;
  const activeTwitchChannel =
    route.view === 'room' &&
    viewModel.connectionStatus === 'connected' &&
    activeMedia?.providerId === 'twitch' &&
    activeMedia.channelName
      ? activeMedia.channelName
      : null;

  useEffect(() => {
    if (!activeTwitchChannel) {
      transport.disconnectStreamChat();
      return;
    }

    let cancelled = false;
    void transport.connectStreamChat(activeTwitchChannel).catch(() => {
      // Connection health status is surfaced cleanly via transportHealth relays
    });

    return () => {
      if (!cancelled) {
        cancelled = true;
        transport.disconnectStreamChat();
      }
    };
  }, [activeTwitchChannel, transport]);

  const streamChatStatus = useMemo<
    'idle' | 'connecting' | 'connected' | 'disconnected'
  >(() => {
    if (!activeTwitchChannel) return 'idle';
    const relay = viewModel.transportHealth.relays.find(
      (r) => r.transportId === 'twitch-irc-overlay'
    );
    if (!relay) return 'connecting';
    switch (relay.status) {
      case 'connecting':
        return 'connecting';
      case 'connected':
        return 'connected';
      case 'degraded':
      case 'disconnected':
        return 'disconnected';
      default:
        return 'idle';
    }
  }, [activeTwitchChannel, viewModel.transportHealth.relays]);

  // Poll real RTCPeerConnection.getStats() telemetry every 3s while in an active room
  useEffect(() => {
    if (route.view !== 'room' || viewModel.connectionStatus !== 'connected') {
      return;
    }
    const timer = window.setInterval(() => {
      void transport.collectTelemetry();
    }, 3000);
    return () => {
      window.clearInterval(timer);
    };
  }, [route.view, viewModel.connectionStatus, transport]);

  // Keep IndexedDB recent room metadata & watch history synced with live room snapshot
  useEffect(() => {
    if (route.view !== 'room' || !viewModel.snapshot) return;
    const snap = viewModel.snapshot;
    const media = snap.playback.media;
    const connectedCount = snap.participants.filter((p) => p.isConnected).length;
    const signature = `${snap.roomId}|${media?.title ?? ''}|${media?.providerId ?? ''}|${media?.thumbnailUrl ?? ''}|${connectedCount}|${viewModel.isHost ? '1' : '0'}`;

    if (signature !== lastMetadataSignatureRef.current) {
      lastMetadataSignatureRef.current = signature;
      void updateRecentRoomMetadata(ctx.storage, route.invite, {
        title: media?.title,
        providerId: media?.providerId,
        thumbnailUrl: media?.thumbnailUrl,
        participantCount: Math.max(1, connectedCount),
        isHost: viewModel.isHost,
        lastJoinedAt: Date.now(),
      });
    }

    for (const entry of snap.history) {
      if (!persistedHistoryIdsRef.current.has(entry.id)) {
        persistedHistoryIdsRef.current.add(entry.id);
        void ctx.storage.addWatchHistoryEntry({
          id: entry.id,
          roomId: snap.roomId,
          media: entry.media,
          playedAtMs: entry.playedAtMs,
          addedByName: entry.addedByName,
        });
      }
    }
  }, [route, viewModel.snapshot, viewModel.isHost, ctx.storage]);

  const handleConsumePendingLocalFile = useCallback(() => {
    setPendingLocalFile(null);
  }, []);

  const handleConsumePendingTabCapture = useCallback(() => {
    setPendingTabCapture(false);
  }, []);

  // Full media provider stage controller
  const stage = useStageMedia({
    bridge: ctx.bridge,
    session,
    viewModel,
    transport,
    voiceEngine,
    pendingLocalFile,
    onConsumePendingLocalFile: handleConsumePendingLocalFile,
    pendingTabCapture,
    onConsumePendingTabCapture: handleConsumePendingTabCapture,
  });

  // Share links for active room (reacts to TMA bot/app preference edits)
  const shareLinks = useMemo(() => {
    if (route.view !== 'room') return null;
    // Reference preferences so memo refreshes if TMA settings change
    void tmaBotUsername;
    void tmaAppShortName;
    return buildShareLinksForPreferences(ctx.bridge, route.invite);
  }, [route, ctx.bridge, tmaBotUsername, tmaAppShortName]);

  // --- LaunchConsole Callbacks ---

  const handleUpdateDisplayName = useCallback(
    async (name: string) => {
      const updated = await ctx.bridge.updateDisplayName(name);
      onIdentityChange(updated);
    },
    [ctx.bridge, onIdentityChange]
  );

  const handleOpenRoom = useCallback(
    async (payload: LaunchRoomPayload) => {
      setErrorBanner(null);

      let resolvedInitialMedia: ParsedMediaRef | undefined = payload.initialMedia;

      if (payload.localFile) {
        const mode = payload.localFileMode ?? 'hash-match';
        const localRef = await createLocalFileMediaRef(payload.localFile, mode);
        resolvedInitialMedia = localRef;
        setPendingLocalFile({
          file: payload.localFile,
          mode,
          hashHex: localRef.localFingerprint?.partialSha256Hex,
        });
      } else if (payload.startTabCapture) {
        resolvedInitialMedia = createTabShareMediaRef();
        setPendingTabCapture(true);
      } else if (resolvedInitialMedia) {
        const plugin = getProviderById(resolvedInitialMedia.providerId);
        if (plugin?.fetchMetadata) {
          try {
            const controller = new AbortController();
            const timeoutId = window.setTimeout(() => controller.abort(), 3500);
            const meta = await plugin.fetchMetadata(resolvedInitialMedia, controller.signal);
            window.clearTimeout(timeoutId);
            resolvedInitialMedia = {
              ...resolvedInitialMedia,
              title: meta.title ?? resolvedInitialMedia.title,
              thumbnailUrl: meta.thumbnailUrl ?? resolvedInitialMedia.thumbnailUrl,
              durationSeconds: meta.durationSeconds ?? resolvedInitialMedia.durationSeconds,
            };
          } catch {
            // Fall back cleanly to parsed URL metadata
          }
        }
      }

      pendingLaunchRef.current = {
        governancePreset: payload.governancePreset,
        resolvedInitialMedia,
        startCountdown: payload.startCountdown,
      };

      await openNewRoom(ctx, {
        governancePreset: payload.governancePreset,
        initialMedia: resolvedInitialMedia,
      });
      await refreshRecentRooms();
    },
    [ctx, refreshRecentRooms]
  );

  const handleJoinInvite = useCallback(
    async (invite: RoomInvitePayload) => {
      setErrorBanner(null);
      const joined = await joinExistingRoom(ctx, invite);
      if (!joined) {
        setErrorBanner(t('errors.invalidInviteLink'));
        return;
      }
      await refreshRecentRooms();
    },
    [ctx, refreshRecentRooms, t]
  );

  const handleRemoveRecentRoom = useCallback(
    async (roomId: string) => {
      await ctx.storage.removeRecentRoom(roomId);
      await refreshRecentRooms();
    },
    [ctx.storage, refreshRecentRooms]
  );

  const handleClearRecentRooms = useCallback(async () => {
    await ctx.storage.clearRecentRooms();
    setRecentRooms([]);
  }, [ctx.storage]);

  // --- RoomWorkspace Callbacks ---

  const handleLeaveRoom = useCallback(async () => {
    activeRoomKeyRef.current = null;
    lastMetadataSignatureRef.current = '';
    voiceEngine.leaveVoice();
    detachAllRemoteVoicePeers();
    lastVoiceStreamRef.current = null;
    lastVoiceReportRef.current = null;
    transport.disconnectStreamChat();
    await transport.setLocalVoiceStream(null);
    await transport.setLocalMediaStream(null);
    await session.leaveRoom();
    ctx.router.navigateToLauncher();
    await refreshRecentRooms();
  }, [
    voiceEngine,
    detachAllRemoteVoicePeers,
    transport,
    session,
    ctx.router,
    refreshRecentRooms,
  ]);

  const handleForceRelayFallback = useCallback(
    (enabled: boolean) => {
      updateNetworkConfig({ forceRelayFallback: enabled });
      transport.forceRelayFallback(enabled);
    },
    [updateNetworkConfig, transport]
  );

  const handleApplyNetworkConfig = useCallback(async () => {
    const latestConfig = usePreferencesStore.getState().network;
    await transport.updateNetworkConfig(latestConfig);
  }, [transport]);

  const handleRefreshTelemetry = useCallback(async () => {
    await transport.collectTelemetry();
  }, [transport]);

  if (route.view === 'room') {
    return (
      <RoomWorkspace
        bridge={ctx.bridge}
        identity={identity}
        session={session}
        viewModel={viewModel}
        stage={stage}
        voiceEngine={voiceEngine}
        voiceState={voiceState}
        shareLinks={shareLinks}
        streamChatStatus={streamChatStatus}
        onLeaveRoom={handleLeaveRoom}
        onForceRelayFallback={handleForceRelayFallback}
        onApplyNetworkConfig={handleApplyNetworkConfig}
        onRefreshTelemetry={handleRefreshTelemetry}
      />
    );
  }

  return (
    <LaunchConsole
      identity={identity}
      bridge={ctx.bridge}
      recentRooms={recentRooms}
      onUpdateDisplayName={handleUpdateDisplayName}
      onOpenRoom={handleOpenRoom}
      onJoinInvite={handleJoinInvite}
      onRemoveRecentRoom={handleRemoveRecentRoom}
      onClearRecentRooms={handleClearRecentRooms}
      errorBanner={errorBanner}
    />
  );
}

export function App() {
  const [runtime, setRuntime] = useState<AppRuntime | null>(null);
  const [identity, setIdentity] = useState<PeerIdentity | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);

  const localePreference = usePreferencesStore((s) => s.locale);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  useEffect(() => {
    let cancelled = false;
    let activeRuntime: AppRuntime | null = null;

    const init = async () => {
      try {
        const ctx = await bootstrapApp();
        if (cancelled) {
          ctx.dispose();
          return;
        }

        const prefs = usePreferencesStore.getState();
        const transport = createTransportBus();
        const voiceEngine = createVoiceEngine({
          initialInputMode: prefs.voiceInputMode,
          initialPttKeybind: prefs.pttKeybind,
          initialVadThresholdDb: prefs.vadThresholdDb,
          initialProcessing: prefs.voiceProcessing,
          initialDucking: prefs.autoDucking,
        });
        const session = createRoomSessionController({
          platform: ctx.bridge,
          transport,
          getNetworkConfig: () => usePreferencesStore.getState().network,
          persistSnapshot: async (snap: ReplicatedRoomSnapshot) => {
            await ctx.storage.saveRoomSnapshot(snap.roomId, snap.lamport.counter, snap);
          },
          loadSnapshot: async (roomId: string) => {
            const rec = await ctx.storage.getRoomSnapshot<ReplicatedRoomSnapshot>(roomId);
            return rec?.snapshot ?? null;
          },
        });

        session.setAudioOffsetMs(prefs.bluetoothAudioOffsetMs);
        session.setDriftStrictness(prefs.driftStrictness);

        activeRuntime = { ctx, transport, voiceEngine, session };
        setBootstrapError(null);
        setIdentity(ctx.identity);
        setRuntime(activeRuntime);
      } catch (err) {
        if (!cancelled) {
          const message =
            err instanceof Error && err.message ? err.message : String(err ?? '');
          setBootstrapError(message);
        }
      }
    };

    void init();

    return () => {
      cancelled = true;
      if (activeRuntime) {
        activeRuntime.session.destroy();
        activeRuntime.voiceEngine.destroy();
        void activeRuntime.transport.disconnect();
        activeRuntime.ctx.dispose();
        activeRuntime = null;
      }
    };
  }, [bootstrapAttempt]);

  const resolvedLocale = useMemo<AppLocale>(() => {
    if (!runtime || !identity) {
      return localePreference === 'ru' ? 'ru' : 'en';
    }
    const detected = detectIdentityLocale(identity, runtime.ctx.bridge.detectPreferredLocale());
    return resolveEffectiveLocale(localePreference, detected);
  }, [runtime, identity, localePreference]);

  const handleBoundaryReset = useCallback(() => {
    if (runtime) {
      runtime.ctx.router.navigateToLauncher({ replace: true });
    }
  }, [runtime]);

  const handleRetryBootstrap = useCallback(() => {
    setBootstrapError(null);
    setBootstrapAttempt((prev) => prev + 1);
  }, []);

  if (bootstrapError !== null) {
    return (
      <I18nProvider
        preference={resolvedLocale}
        onPreferenceChange={(next) => updatePreferences({ locale: next })}
      >
        <KadrErrorBoundary onReset={handleRetryBootstrap}>
          <BootstrapErrorFrame
            message={bootstrapError}
            onRetry={handleRetryBootstrap}
          />
        </KadrErrorBoundary>
      </I18nProvider>
    );
  }

  if (!runtime || !identity) {
    return <BootstrapLoadingFrame />;
  }

  return (
    <I18nProvider
      preference={resolvedLocale}
      onPreferenceChange={(next) => updatePreferences({ locale: next })}
    >
      <ThemeProvider bridge={runtime.ctx.bridge}>
        <KadrErrorBoundary onReset={handleBoundaryReset}>
          <AppShell
            runtime={runtime}
            identity={identity}
            onIdentityChange={setIdentity}
          />
        </KadrErrorBoundary>
      </ThemeProvider>
    </I18nProvider>
  );
}

export default App;
