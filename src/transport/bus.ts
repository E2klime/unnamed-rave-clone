import { deriveRoomKeys, generateMessageId } from './crypto';
import { LocalBroadcastTransport } from './local-broadcast';
import { MatrixBridgeTransport } from './matrix';
import { NostrE2eeTransport } from './nostr-e2ee';
import { TrackerWssTransport } from './tracker-wss';
import { TwitchIrcClient } from './twitch-irc';
import type {
  ConnectionRoute,
  DerivedRoomKeys,
  NetworkUserConfig,
  PeerNetTelemetry,
  RelayHealth,
  StreamChatMessage,
  TransportBus,
  TransportBusConnectParams,
  TransportEnvelope,
  TransportHealthSummary,
  TransportId,
} from './types';
import {
  WebRtcMeshStarManager,
  type WebRtcSignalPayload,
} from './webrtc-mesh-star';
import { WsSignalingTransport } from './ws-signaling';

const MAX_DEDUP_ENTRIES = 4096;
const DEDUP_TTL_MS = 120_000;

function isWebRtcSignalPayload(payload: unknown): payload is WebRtcSignalPayload {
  if (!payload || typeof payload !== 'object') return false;
  const candidate = payload as Record<string, unknown>;
  return (
    candidate.signalType === 'description' ||
    candidate.signalType === 'candidate' ||
    candidate.signalType === 'stream-meta'
  );
}

/**
 * Creates a multi-layer Neutral Transport Bus orchestrating:
 *  - WebRTC DataChannels (Full Mesh <= 6 / Host-Routed Star 7+)
 *  - Same-origin BroadcastChannel (<25 ms offline multi-tab WebRTC handshakes)
 *  - Public Nostr Relays (NIP-01 + AES-256-GCM E2EE)
 *  - Optional micro-WS Signaling Server (stateless, degrades cleanly to serverless)
 *  - Serverless WebTorrent WSS Trackers
 *  - Optional Matrix Client-Server v3 Bridge
 *  - Direct Browser Twitch IRC Stream Chat Overlay
 *
 * Deduplicates incoming envelopes by `(senderPeerId, msgId)` across all concurrent transports.
 */
export function createTransportBus(): TransportBus {
  let keys: DerivedRoomKeys | null = null;
  let roomId = '';
  let localPeerId = '';
  let isHost = false;
  let hostPeerId: string | null = null;
  let telegramInitDataRaw: string | undefined;
  let networkConfig: NetworkUserConfig | null = null;
  let relayFallbackForced = false;
  let connected = false;

  const knownPeers = new Set<string>();
  const dedupCache = new Map<string, number>();

  const envelopeListeners = new Set<(envelope: TransportEnvelope) => void>();
  const healthListeners = new Set<(summary: TransportHealthSummary) => void>();
  const peerJoinListeners = new Set<(peerId: string) => void>();
  const peerLeaveListeners = new Set<(peerId: string) => void>();
  const remoteMediaListeners = new Set<
    (peerId: string, stream: MediaStream, kind: 'media' | 'voice') => void
  >();
  const streamChatListeners = new Set<(msg: StreamChatMessage) => void>();

  let latestPeerTelemetry: readonly PeerNetTelemetry[] = [];

  const isDuplicateEnvelope = (senderPeerId: string, msgId: string): boolean => {
    const dedupKey = `${senderPeerId}:${msgId}`;
    const nowMs = Date.now();
    const existing = dedupCache.get(dedupKey);
    if (existing !== undefined && nowMs - existing < DEDUP_TTL_MS) {
      return true;
    }
    dedupCache.set(dedupKey, nowMs);
    if (dedupCache.size > MAX_DEDUP_ENTRIES) {
      let pruned = 0;
      for (const [k, ts] of dedupCache.entries()) {
        if (nowMs - ts >= DEDUP_TTL_MS || pruned < 256) {
          dedupCache.delete(k);
          pruned += 1;
        }
        if (dedupCache.size <= MAX_DEDUP_ENTRIES - 256) break;
      }
    }
    return false;
  };

  const registerPeer = (peerId: string): void => {
    if (!peerId || peerId === localPeerId) return;
    const isNew = !knownPeers.has(peerId);
    knownPeers.add(peerId);
    webrtc.registerDiscoveredPeer(peerId);
    if (isNew) {
      for (const cb of peerJoinListeners) cb(peerId);
      emitHealth();
    }
  };

  const unregisterPeer = (peerId: string): void => {
    if (!peerId || !knownPeers.has(peerId)) return;
    knownPeers.delete(peerId);
    webrtc.removePeer(peerId);
    for (const cb of peerLeaveListeners) cb(peerId);
    emitHealth();
  };

  const sendSignalEnvelope = async (
    targetPeerId: string,
    signal: WebRtcSignalPayload
  ): Promise<void> => {
    if (!connected || !keys) return;
    const envelope: TransportEnvelope<WebRtcSignalPayload> = {
      id: generateMessageId(),
      kind: 'webrtc-signal',
      roomId,
      senderPeerId: localPeerId,
      targetPeerId,
      lamport: 0,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: signal,
    };

    const tasks: Promise<unknown>[] = [];
    if (localBroadcast.isConnected()) {
      tasks.push(localBroadcast.sendEnvelope(envelope));
    }
    if (wsSignaling.isConnected()) {
      tasks.push(wsSignaling.sendEnvelope(envelope));
    }
    if (nostr.hasConnectedRelay()) {
      tasks.push(nostr.publishEnvelope(envelope));
    }
    if (tracker.hasConnectedTracker()) {
      tasks.push(tracker.sendEnvelope(envelope));
    }
    await Promise.allSettled(tasks);
  };

  const handleIncomingEnvelope = (envelope: TransportEnvelope): void => {
    if (!connected) return;
    if (envelope.senderPeerId === localPeerId) return;
    if (envelope.roomId !== roomId) return;
    if (envelope.targetPeerId && envelope.targetPeerId !== localPeerId) return;

    if (isDuplicateEnvelope(envelope.senderPeerId, envelope.id)) {
      return;
    }

    // Track peer presence & inferred Host ID for Star routing
    if (!envelope.senderPeerId.startsWith('matrix:')) {
      registerPeer(envelope.senderPeerId);
    }

    if (envelope.kind === 'host-heartbeat') {
      if (!isHost && hostPeerId !== envelope.senderPeerId) {
        hostPeerId = envelope.senderPeerId;
        webrtc.updateTopology(isHost, hostPeerId, Array.from(knownPeers));
      }
    } else if (
      envelope.kind === 'room-snapshot' &&
      envelope.payload &&
      typeof envelope.payload === 'object' &&
      'hostPeerId' in envelope.payload &&
      typeof (envelope.payload as { hostPeerId: unknown }).hostPeerId === 'string'
    ) {
      const snapHost = (envelope.payload as { hostPeerId: string }).hostPeerId;
      if (!isHost && snapHost && snapHost !== hostPeerId) {
        hostPeerId = snapHost;
        webrtc.updateTopology(isHost, hostPeerId, Array.from(knownPeers));
      }
    }

    if (envelope.kind === 'webrtc-signal') {
      if (isWebRtcSignalPayload(envelope.payload)) {
        void webrtc.handleSignal(envelope.senderPeerId, envelope.payload);
      }
      return;
    }

    for (const cb of envelopeListeners) {
      cb(envelope);
    }
  };

  const webrtc = new WebRtcMeshStarManager({
    onSignal: (targetPeerId, signal) => {
      void sendSignalEnvelope(targetPeerId, signal);
    },
    onEnvelope: handleIncomingEnvelope,
    onPeerConnected: () => {
      emitHealth();
    },
    onPeerDisconnected: () => {
      emitHealth();
    },
    onRemoteMediaStream: (peerId, stream, kind) => {
      for (const cb of remoteMediaListeners) {
        cb(peerId, stream, kind);
      }
    },
    onStateChange: () => {
      emitHealth();
    },
  });

  const localBroadcast = new LocalBroadcastTransport({
    onEnvelope: handleIncomingEnvelope,
    onPeerDiscovered: (peerId) => {
      registerPeer(peerId);
    },
    onPeerLeft: (peerId) => {
      unregisterPeer(peerId);
    },
  });

  const wsSignaling = new WsSignalingTransport({
    onEnvelope: handleIncomingEnvelope,
    onPeerJoined: (peerId) => {
      registerPeer(peerId);
    },
    onPeerLeft: (peerId) => {
      unregisterPeer(peerId);
    },
    onHealthChange: () => {
      emitHealth();
    },
  });

  const nostr = new NostrE2eeTransport({
    onEnvelope: handleIncomingEnvelope,
    onHealthChange: () => {
      emitHealth();
    },
  });

  const tracker = new TrackerWssTransport({
    onEnvelope: handleIncomingEnvelope,
    onHealthChange: () => {
      emitHealth();
    },
  });

  const matrix = new MatrixBridgeTransport({
    onEnvelope: handleIncomingEnvelope,
    onHealthChange: () => {
      emitHealth();
    },
  });

  const twitchIrc = new TwitchIrcClient({
    onMessage: (msg) => {
      for (const cb of streamChatListeners) cb(msg);
    },
    onHealthChange: () => {
      emitHealth();
    },
  });

  const buildHealthSummary = (
    peerStats: readonly PeerNetTelemetry[]
  ): TransportHealthSummary => {
    const relays: RelayHealth[] = [];

    const wsHealth = wsSignaling.getHealth();
    if (wsHealth.status !== 'disabled') relays.push(wsHealth);

    relays.push(...nostr.getRelayHealth());
    relays.push(...tracker.getRelayHealth());

    const matrixHealth = matrix.getHealth();
    if (matrixHealth.status !== 'disabled') relays.push(matrixHealth);

    const twitchHealth = twitchIrc.getHealth();
    if (twitchHealth.status !== 'disabled') relays.push(twitchHealth);

    const connectedP2PPeers = webrtc.getConnectedPeerCount();
    const hasNostr = nostr.hasConnectedRelay();
    const hasWs = wsSignaling.isConnected();
    const hasTracker = tracker.hasConnectedTracker();
    const hasMatrix = matrix.isConnected();

    let activePrimaryTransport: TransportId | 'none' = 'none';
    if (!relayFallbackForced && connectedP2PPeers > 0) {
      activePrimaryTransport = 'webrtc-dc';
    } else if (hasNostr) {
      activePrimaryTransport = 'nostr-e2ee';
    } else if (hasWs) {
      activePrimaryTransport = 'ws-signaling';
    } else if (hasMatrix) {
      activePrimaryTransport = 'matrix-optional';
    } else if (hasTracker) {
      activePrimaryTransport = 'tracker-wss';
    } else if (localBroadcast.isConnected()) {
      activePrimaryTransport = 'webrtc-dc';
    }

    let selfRoute: ConnectionRoute = 'disconnected';
    if (relayFallbackForced) {
      selfRoute = hasNostr || hasTracker || hasMatrix ? 'neutral-relay' : hasWs ? 'ws-signaling' : 'neutral-relay';
    } else if (connectedP2PPeers > 0) {
      if (peerStats.some((p) => p.dataChannelOpen && p.route === 'lan-host')) {
        selfRoute = 'lan-host';
      } else if (peerStats.some((p) => p.dataChannelOpen && p.route === 'direct-p2p')) {
        selfRoute = 'direct-p2p';
      } else if (peerStats.some((p) => p.dataChannelOpen && p.route === 'turn-relay')) {
        selfRoute = 'turn-relay';
      } else {
        selfRoute = 'direct-p2p';
      }
    } else if (hasNostr || hasTracker || hasMatrix) {
      selfRoute = 'neutral-relay';
    } else if (hasWs) {
      selfRoute = 'ws-signaling';
    } else if (localBroadcast.isConnected()) {
      selfRoute = 'lan-host';
    }

    const isServerlessOnly =
      !networkConfig ||
      networkConfig.signalingMode === 'serverless' ||
      !networkConfig.enableMicroSignaling ||
      !hasWs;

    return {
      topology: webrtc.getTopology(),
      activePrimaryTransport,
      selfRoute,
      connectedP2PPeers,
      totalKnownPeers: knownPeers.size,
      relays,
      peers: peerStats,
      isServerlessOnly,
      relayFallbackForced,
    };
  };

  const emitHealth = (): void => {
    const summary = buildHealthSummary(
      latestPeerTelemetry.length > 0
        ? latestPeerTelemetry
        : webrtc.getPeerTelemetrySnapshot()
    );
    for (const cb of healthListeners) {
      cb(summary);
    }
  };

  const applyNetworkTransports = async (config: NetworkUserConfig): Promise<void> => {
    networkConfig = config;
    relayFallbackForced = config.forceRelayFallback;

    if (!connected || !keys) {
      emitHealth();
      return;
    }

    webrtc.updateIceServers(config.customIceServers);

    const allowMicroWs =
      config.enableMicroSignaling &&
      config.signalingMode !== 'serverless' &&
      config.signalingServerUrl.trim().length > 0;

    if (allowMicroWs) {
      wsSignaling.connect({
        url: config.signalingServerUrl,
        keys,
        localPeerId,
        telegramInitDataRaw,
      });
    } else {
      wsSignaling.disconnect();
    }

    const allowNostr = config.enableNostr && config.signalingMode !== 'micro-ws';
    if (allowNostr && config.nostrRelays.length > 0) {
      nostr.connect({
        relays: config.nostrRelays,
        keys,
        localPeerId,
      });
    } else {
      nostr.disconnect();
    }

    const allowTracker =
      config.enableTrackerFallback && config.signalingMode !== 'micro-ws';
    if (allowTracker && config.trackerUrls.length > 0) {
      tracker.connect({
        trackerUrls: config.trackerUrls,
        keys,
        localPeerId,
      });
    } else {
      tracker.disconnect();
    }

    if (config.matrix.enabled) {
      void matrix.connect({
        config: config.matrix,
        keys,
        localPeerId,
      });
    } else {
      matrix.disconnect();
    }

    emitHealth();
  };

  const bus: TransportBus = {
    async connect(params: TransportBusConnectParams): Promise<DerivedRoomKeys> {
      await bus.disconnect();

      const derived = await deriveRoomKeys(params.roomId, params.roomSecret);
      keys = derived;
      roomId = params.roomId;
      localPeerId = params.localPeerId;
      isHost = params.isHost;
      hostPeerId = params.isHost ? params.localPeerId : null;
      telegramInitDataRaw = params.telegramInitDataRaw;
      networkConfig = params.networkConfig;
      relayFallbackForced = params.networkConfig.forceRelayFallback;
      connected = true;

      webrtc.start({
        localPeerId,
        isHost,
        hostPeerId,
        customIceServers: params.networkConfig.customIceServers,
      });

      localBroadcast.connect(derived, localPeerId);
      await applyNetworkTransports(params.networkConfig);

      return derived;
    },

    async disconnect(): Promise<void> {
      connected = false;
      const clearedPeers = Array.from(knownPeers);
      knownPeers.clear();
      webrtc.stop();
      localBroadcast.disconnect();
      wsSignaling.disconnect();
      nostr.disconnect();
      tracker.disconnect();
      matrix.disconnect();
      twitchIrc.disconnect();
      dedupCache.clear();
      latestPeerTelemetry = [];
      keys = null;
      roomId = '';
      hostPeerId = null;
      for (const peerId of clearedPeers) {
        for (const cb of peerLeaveListeners) {
          cb(peerId);
        }
      }
      emitHealth();
    },

    updateRole(nextIsHost: boolean, knownPeerIds?: readonly string[]): void {
      isHost = nextIsHost;
      if (nextIsHost) {
        hostPeerId = localPeerId;
      }
      if (knownPeerIds) {
        for (const id of knownPeerIds) {
          if (id && id !== localPeerId) knownPeers.add(id);
        }
      }
      webrtc.updateTopology(isHost, hostPeerId, Array.from(knownPeers));
      emitHealth();
    },

    async updateNetworkConfig(config: NetworkUserConfig): Promise<void> {
      await applyNetworkTransports(config);
    },

    async send<TPayload>(
      partial: Omit<
        TransportEnvelope<TPayload>,
        'id' | 'roomId' | 'senderPeerId' | 'sentAtMs' | 'transport'
      >
    ): Promise<void> {
      if (!connected || !keys) return;

      const envelope: TransportEnvelope<TPayload> = {
        ...partial,
        id: generateMessageId(),
        roomId,
        senderPeerId: localPeerId,
        sentAtMs: Date.now(),
      };

      // Prevent echo if looped back by any relay
      isDuplicateEnvelope(localPeerId, envelope.id);

      let p2pDelivered: readonly string[] = [];
      if (!relayFallbackForced) {
        p2pDelivered = webrtc.sendEnvelope(envelope);
      }

      const activeHostPeerId = hostPeerId;
      const targetDeliveredOverP2P =
        webrtc.getTopology() === 'host-star' &&
        !isHost &&
        activeHostPeerId !== null &&
        activeHostPeerId !== localPeerId
          ? p2pDelivered.includes(activeHostPeerId)
          : envelope.targetPeerId
            ? p2pDelivered.includes(envelope.targetPeerId)
            : knownPeers.size > 0 && p2pDelivered.length >= knownPeers.size;

      const needsFallbackRelay = relayFallbackForced || !targetDeliveredOverP2P;
      const shouldMirrorPersistentChat = envelope.kind === 'chat-message';
      const shouldMirrorPresenceOrSnapshot =
        envelope.kind === 'presence-beacon' ||
        envelope.kind === 'room-snapshot' ||
        envelope.kind === 'peer-knock' ||
        envelope.kind === 'peer-knock-decision';

      const sendTasks: Promise<unknown>[] = [];

      // Always allow fast same-origin tab sync when fallback needed or control packets
      if (localBroadcast.isConnected() && (needsFallbackRelay || shouldMirrorPresenceOrSnapshot)) {
        sendTasks.push(localBroadcast.sendEnvelope(envelope));
      }

      if (
        wsSignaling.isConnected() &&
        (needsFallbackRelay || shouldMirrorPresenceOrSnapshot)
      ) {
        sendTasks.push(wsSignaling.sendEnvelope(envelope));
      }

      if (
        nostr.hasConnectedRelay() &&
        (needsFallbackRelay || shouldMirrorPersistentChat || shouldMirrorPresenceOrSnapshot)
      ) {
        sendTasks.push(nostr.publishEnvelope(envelope));
      }

      if (
        tracker.hasConnectedTracker() &&
        needsFallbackRelay &&
        (envelope.kind === 'presence-beacon' || envelope.kind === 'webrtc-signal')
      ) {
        sendTasks.push(tracker.sendEnvelope(envelope));
      }

      if (matrix.isConnected() && (shouldMirrorPersistentChat || relayFallbackForced)) {
        sendTasks.push(matrix.sendEnvelope(envelope));
      }

      if (sendTasks.length > 0) {
        await Promise.allSettled(sendTasks);
      }
    },

    forceRelayFallback(enabled: boolean): void {
      relayFallbackForced = enabled;
      if (networkConfig) {
        networkConfig = { ...networkConfig, forceRelayFallback: enabled };
      }
      emitHealth();
    },

    async setLocalMediaStream(stream: MediaStream | null): Promise<void> {
      await webrtc.setLocalMediaStream(stream);
    },

    async setLocalVoiceStream(stream: MediaStream | null): Promise<void> {
      await webrtc.setLocalVoiceStream(stream);
    },

    getPeerConnections(): ReadonlyMap<string, RTCPeerConnection> {
      return webrtc.getPeerConnections();
    },

    getHealthSummary(): TransportHealthSummary {
      return buildHealthSummary(
        latestPeerTelemetry.length > 0
          ? latestPeerTelemetry
          : webrtc.getPeerTelemetrySnapshot()
      );
    },

    async collectTelemetry(): Promise<TransportHealthSummary> {
      latestPeerTelemetry = await webrtc.collectAllStats();
      const summary = buildHealthSummary(latestPeerTelemetry);
      for (const cb of healthListeners) {
        cb(summary);
      }
      return summary;
    },

    onEnvelope(cb: (envelope: TransportEnvelope) => void): () => void {
      envelopeListeners.add(cb);
      return () => {
        envelopeListeners.delete(cb);
      };
    },

    onHealthChange(cb: (summary: TransportHealthSummary) => void): () => void {
      healthListeners.add(cb);
      return () => {
        healthListeners.delete(cb);
      };
    },

    onPeerJoin(cb: (peerId: string) => void): () => void {
      peerJoinListeners.add(cb);
      return () => {
        peerJoinListeners.delete(cb);
      };
    },

    onPeerLeave(cb: (peerId: string) => void): () => void {
      peerLeaveListeners.add(cb);
      return () => {
        peerLeaveListeners.delete(cb);
      };
    },

    onRemoteMediaStream(
      cb: (peerId: string, stream: MediaStream, kind: 'media' | 'voice') => void
    ): () => void {
      remoteMediaListeners.add(cb);
      return () => {
        remoteMediaListeners.delete(cb);
      };
    },

    async connectStreamChat(
      channel: string,
      oauthToken?: string,
      username?: string
    ): Promise<void> {
      await twitchIrc.connect(channel, oauthToken, username);
    },

    disconnectStreamChat(): void {
      twitchIrc.disconnect();
    },

    onStreamChatMessage(cb: (msg: StreamChatMessage) => void): () => void {
      streamChatListeners.add(cb);
      return () => {
        streamChatListeners.delete(cb);
      };
    },
  };

  return bus;
}
