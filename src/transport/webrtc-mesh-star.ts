import { DEFAULT_STUN_SERVERS } from '../config';
import { applyOpusVoiceSdpParams } from '../voice/vad';
import type {
  ChannelReliability,
  ConnectionRoute,
  CustomIceServer,
  PeerNetTelemetry,
  TopologyMode,
  TransportEnvelope,
} from './types';

export const MESH_MAX_PEERS = 6;
export const RELIABLE_CHANNEL_LABEL = 'kadr-reliable';
export const FAST_CHANNEL_LABEL = 'kadr-fast';

export type WebRtcSignalPayload =
  | {
      readonly signalType: 'description';
      readonly description: RTCSessionDescriptionInit;
    }
  | {
      readonly signalType: 'candidate';
      readonly candidate: RTCIceCandidateInit;
    }
  | {
      readonly signalType: 'stream-meta';
      readonly streamId: string;
      readonly kind: 'media' | 'voice';
    };

interface DataChannelWirePacket {
  readonly envelope: TransportEnvelope;
  readonly ttl: number;
}

export interface BroadcastEncodingOptions {
  readonly maxBitrateKbps?: number;
  readonly maxFps?: number;
  readonly scaleResolutionDownBy?: number;
}

interface PreviousByteSnapshot {
  readonly timestampMs: number;
  readonly bytesSent: number;
  readonly bytesReceived: number;
}

interface PeerSession {
  readonly peerId: string;
  readonly pc: RTCPeerConnection;
  readonly polite: boolean;
  reliableChannel: RTCDataChannel | null;
  fastChannel: RTCDataChannel | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  mediaSenders: RTCRtpSender[];
  voiceSenders: RTCRtpSender[];
  streamKindHints: Map<string, 'media' | 'voice'>;
  prevStats: PreviousByteSnapshot | null;
  telemetry: PeerNetTelemetry;
}

export interface WebRtcManagerCallbacks {
  readonly onSignal: (targetPeerId: string, signal: WebRtcSignalPayload) => void;
  readonly onEnvelope: (envelope: TransportEnvelope) => void;
  readonly onPeerConnected?: (peerId: string) => void;
  readonly onPeerDisconnected?: (peerId: string) => void;
  readonly onRemoteMediaStream?: (
    peerId: string,
    stream: MediaStream,
    kind: 'media' | 'voice'
  ) => void;
  readonly onStateChange?: () => void;
}

export function buildIceServers(
  customIceServers: readonly CustomIceServer[]
): RTCIceServer[] {
  const servers: RTCIceServer[] = DEFAULT_STUN_SERVERS.map((url) => ({ urls: url }));
  for (const custom of customIceServers) {
    const urls: string | string[] =
      typeof custom.urls === 'string'
        ? custom.urls.trim()
        : custom.urls.map((u) => u.trim()).filter((u) => u.length > 0);
    if ((Array.isArray(urls) && urls.length === 0) || (!Array.isArray(urls) && !urls)) {
      continue;
    }
    const entry: RTCIceServer = { urls };
    if (custom.username) entry.username = custom.username;
    if (custom.credential) entry.credential = custom.credential;
    servers.push(entry);
  }
  return servers;
}

export function computeTopologyMode(totalPeerCount: number): TopologyMode {
  return totalPeerCount <= MESH_MAX_PEERS ? 'mesh' : 'host-star';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Native RTCPeerConnection manager with:
 *  - Perfect Negotiation (`polite = localPeerId < remotePeerId`)
 *  - Dual negotiated DataChannels (`kadr-reliable` ordered, `kadr-fast` unordered maxRetransmits=0)
 *  - Adaptive topology (Full Mesh <= 6 peers, Host-Routed Star 7+ peers with TTL forwarding)
 *  - Voice & video broadcast transceivers with `RTCRtpSender.setParameters()` tuning
 *  - Real `RTCPeerConnection.getStats()` telemetry extraction
 */
export class WebRtcMeshStarManager {
  private readonly callbacks: WebRtcManagerCallbacks;
  private readonly sessions = new Map<string, PeerSession>();
  private readonly peerConnectionsView = new Map<string, RTCPeerConnection>();
  private localPeerId = '';
  private isHost = false;
  private hostPeerId: string | null = null;
  private topology: TopologyMode = 'mesh';
  private knownPeers = new Set<string>();
  private iceServers: RTCIceServer[] = DEFAULT_STUN_SERVERS.map((url) => ({ urls: url }));
  private localMediaStream: MediaStream | null = null;
  private localVoiceStream: MediaStream | null = null;
  private broadcastEncoding: BroadcastEncodingOptions = {
    maxBitrateKbps: 4500,
    maxFps: 30,
  };
  private opusDtxLowBandwidth = true;
  private active = false;

  constructor(callbacks: WebRtcManagerCallbacks) {
    this.callbacks = callbacks;
  }

  public isSupported(): boolean {
    return typeof globalThis.RTCPeerConnection === 'function';
  }

  public getTopology(): TopologyMode {
    return this.topology;
  }

  public getPeerConnections(): ReadonlyMap<string, RTCPeerConnection> {
    return this.peerConnectionsView;
  }

  public getConnectedPeerCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      if (
        session.reliableChannel?.readyState === 'open' ||
        session.fastChannel?.readyState === 'open'
      ) {
        count += 1;
      }
    }
    return count;
  }

  public hasOpenChannelTo(peerId: string): boolean {
    const session = this.sessions.get(peerId);
    if (!session) return false;
    return (
      session.reliableChannel?.readyState === 'open' ||
      session.fastChannel?.readyState === 'open'
    );
  }

  public getPeerTelemetrySnapshot(): readonly PeerNetTelemetry[] {
    return Array.from(this.sessions.values()).map((s) => s.telemetry);
  }

  public start(params: {
    readonly localPeerId: string;
    readonly isHost: boolean;
    readonly hostPeerId?: string | null;
    readonly customIceServers: readonly CustomIceServer[];
  }): void {
    this.stop();
    this.localPeerId = params.localPeerId;
    this.isHost = params.isHost;
    this.hostPeerId = params.isHost ? params.localPeerId : (params.hostPeerId ?? null);
    this.iceServers = buildIceServers(params.customIceServers);
    this.active = true;
  }

  public updateIceServers(customIceServers: readonly CustomIceServer[]): void {
    this.iceServers = buildIceServers(customIceServers);
    for (const session of this.sessions.values()) {
      try {
        session.pc.setConfiguration({ iceServers: this.iceServers });
      } catch {
        // Some browsers disallow live setConfiguration updates on closed/connecting PCs
      }
    }
  }

  public updateTopology(
    isHost: boolean,
    hostPeerId: string | null,
    knownPeerIds?: readonly string[]
  ): void {
    this.isHost = isHost;
    this.hostPeerId = isHost ? this.localPeerId : (hostPeerId ?? this.hostPeerId);

    if (knownPeerIds) {
      this.knownPeers = new Set(knownPeerIds.filter((id) => id !== this.localPeerId));
    }

    const totalPeers = this.knownPeers.size + 1; // including self
    this.topology = computeTopologyMode(totalPeers);

    if (!this.active || !this.isSupported()) {
      this.callbacks.onStateChange?.();
      return;
    }

    if (this.topology === 'mesh' || this.isHost) {
      for (const peerId of this.knownPeers) {
        this.ensurePeerSession(peerId, true);
      }
    } else if (this.hostPeerId && this.hostPeerId !== this.localPeerId) {
      // Host-Routed Star: non-host connects directly to Host and trims non-host viewer edges
      // WITHOUT deleting trimmed peers from `knownPeers` (prevents Mesh <-> Host-Star oscillation)
      this.ensurePeerSession(this.hostPeerId, true);
      for (const peerId of Array.from(this.sessions.keys())) {
        if (peerId !== this.hostPeerId) {
          this.closePeerSession(peerId);
        }
      }
    }

    this.callbacks.onStateChange?.();
  }

  public registerDiscoveredPeer(peerId: string): void {
    if (!this.active || !peerId || peerId === this.localPeerId) return;
    this.knownPeers.add(peerId);
    const totalPeers = this.knownPeers.size + 1;
    this.topology = computeTopologyMode(totalPeers);

    if (!this.isSupported()) return;

    if (this.topology === 'host-star' && !this.isHost && this.hostPeerId) {
      this.ensurePeerSession(this.hostPeerId, true);
      for (const sessionPeerId of Array.from(this.sessions.keys())) {
        if (sessionPeerId !== this.hostPeerId) {
          this.closePeerSession(sessionPeerId);
        }
      }
    } else {
      const shouldConnect =
        this.topology === 'mesh' ||
        this.isHost ||
        !this.hostPeerId ||
        peerId === this.hostPeerId;

      if (shouldConnect) {
        this.ensurePeerSession(peerId, true);
      }
    }
    this.callbacks.onStateChange?.();
  }

  /**
   * Closes the RTCPeerConnection and DataChannels for `peerId` without removing
   * the peer from `this.knownPeers` (used when trimming viewer edges in Host-Star mode).
   */
  public closePeerSession(peerId: string): void {
    const session = this.sessions.get(peerId);
    if (!session) return;

    this.sessions.delete(peerId);
    this.peerConnectionsView.delete(peerId);

    try {
      session.reliableChannel?.close();
    } catch {
      // Ignore
    }
    try {
      session.fastChannel?.close();
    } catch {
      // Ignore
    }
    session.pc.onicecandidate = null;
    session.pc.onnegotiationneeded = null;
    session.pc.oniceconnectionstatechange = null;
    session.pc.onconnectionstatechange = null;
    session.pc.ondatachannel = null;
    session.pc.ontrack = null;
    try {
      session.pc.close();
    } catch {
      // Ignore
    }
    this.callbacks.onPeerDisconnected?.(peerId);
    this.callbacks.onStateChange?.();
  }

  /**
   * Permanently removes a peer from `this.knownPeers`, recomputes topology,
   * and closes any active RTCPeerConnection session.
   */
  public removePeer(peerId: string): void {
    const removed = this.knownPeers.delete(peerId);
    if (removed) {
      const totalPeers = this.knownPeers.size + 1;
      this.topology = computeTopologyMode(totalPeers);
    }
    this.closePeerSession(peerId);
  }

  public async handleSignal(
    fromPeerId: string,
    signal: WebRtcSignalPayload
  ): Promise<void> {
    if (!this.active || !this.isSupported() || fromPeerId === this.localPeerId) return;
    this.knownPeers.add(fromPeerId);

    const session = this.ensurePeerSession(fromPeerId, false);
    if (!session) return;

    if (signal.signalType === 'stream-meta') {
      session.streamKindHints.set(signal.streamId, signal.kind);
      return;
    }

    const { pc } = session;

    if (signal.signalType === 'description') {
      const description = signal.description;
      const readyForOffer =
        !session.makingOffer &&
        (pc.signalingState === 'stable' || session.isSettingRemoteAnswerPending);
      const offerCollision = description.type === 'offer' && !readyForOffer;

      session.ignoreOffer = !session.polite && offerCollision;
      if (session.ignoreOffer) {
        return;
      }

      session.isSettingRemoteAnswerPending = description.type === 'answer';
      try {
        if (offerCollision && pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        await pc.setRemoteDescription(description);
      } finally {
        session.isSettingRemoteAnswerPending = false;
      }

      await this.flushPendingCandidates(session);

      if (description.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(this.tuneLocalDescription(answer));
        if (pc.localDescription) {
          this.callbacks.onSignal(fromPeerId, {
            signalType: 'description',
            description: {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp,
            },
          });
        }
      }
      return;
    }

    if (signal.signalType === 'candidate') {
      if (!pc.remoteDescription) {
        session.pendingCandidates.push(signal.candidate);
        return;
      }
      try {
        await pc.addIceCandidate(signal.candidate);
      } catch {
        if (!session.ignoreOffer) {
          // Ignore stale or malformed ICE candidates from transient network shifts
        }
      }
    }
  }

  /**
   * Sends an envelope over WebRTC DataChannels.
   * Returns the list of peer IDs to whom the packet was actually transmitted over an open channel.
   */
  public sendEnvelope(envelope: TransportEnvelope, ttl = 2): readonly string[] {
    const deliveredPeers: string[] = [];
    const wire: DataChannelWirePacket = { envelope, ttl };
    const serialized = JSON.stringify(wire);

    if (envelope.targetPeerId) {
      const direct = this.sessions.get(envelope.targetPeerId);
      if (direct && this.writeToSession(direct, envelope.reliability, serialized)) {
        deliveredPeers.push(direct.peerId);
        return deliveredPeers;
      }
      // In Host-Star mode, route targeted viewer-to-viewer packets through Host
      if (
        this.topology === 'host-star' &&
        !this.isHost &&
        this.hostPeerId &&
        this.hostPeerId !== envelope.targetPeerId
      ) {
        const hostSession = this.sessions.get(this.hostPeerId);
        if (hostSession && this.writeToSession(hostSession, envelope.reliability, serialized)) {
          deliveredPeers.push(hostSession.peerId);
        }
      }
      return deliveredPeers;
    }

    for (const session of this.sessions.values()) {
      if (this.writeToSession(session, envelope.reliability, serialized)) {
        deliveredPeers.push(session.peerId);
      }
    }
    return deliveredPeers;
  }

  public async setLocalMediaStream(stream: MediaStream | null): Promise<void> {
    this.localMediaStream = stream;
    for (const session of this.sessions.values()) {
      await this.syncStreamSlot(session, 'media', stream);
    }
  }

  public async setLocalVoiceStream(stream: MediaStream | null): Promise<void> {
    this.localVoiceStream = stream;
    for (const session of this.sessions.values()) {
      await this.syncStreamSlot(session, 'voice', stream);
    }
  }

  public setOpusDtxLowBandwidth(enabled: boolean): void {
    this.opusDtxLowBandwidth = enabled;
  }

  public async updateBroadcastEncoding(
    options: BroadcastEncodingOptions
  ): Promise<void> {
    this.broadcastEncoding = { ...this.broadcastEncoding, ...options };
    for (const session of this.sessions.values()) {
      for (const sender of session.mediaSenders) {
        if (sender.track?.kind === 'video') {
          await this.applyVideoSenderParameters(sender, this.broadcastEncoding);
        }
      }
    }
  }

  /**
   * Queries real `RTCPeerConnection.getStats()` across all peer connections.
   * Never fabricates metrics; unavailable measurements remain `null`.
   */
  public async collectAllStats(): Promise<readonly PeerNetTelemetry[]> {
    const results: PeerNetTelemetry[] = [];
    const nowMs = Date.now();

    for (const session of this.sessions.values()) {
      const stats = await this.collectPeerStats(session, nowMs);
      session.telemetry = stats;
      results.push(stats);
    }
    return results;
  }

  public stop(): void {
    this.active = false;
    for (const peerId of Array.from(this.sessions.keys())) {
      this.closePeerSession(peerId);
    }
    this.knownPeers.clear();
    this.topology = 'mesh';
    this.localMediaStream = null;
    this.localVoiceStream = null;
  }

  private ensurePeerSession(peerId: string, initiateIfImpolite: boolean): PeerSession | null {
    const existing = this.sessions.get(peerId);
    if (existing) return existing;
    if (!this.isSupported()) return null;

    const polite = this.localPeerId < peerId;
    const pc = new RTCPeerConnection({ iceServers: this.iceServers });

    const session: PeerSession = {
      peerId,
      pc,
      polite,
      reliableChannel: null,
      fastChannel: null,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      mediaSenders: [],
      voiceSenders: [],
      streamKindHints: new Map(),
      prevStats: null,
      telemetry: {
        peerId,
        route: 'disconnected',
        transport: 'webrtc-dc',
        rttMs: null,
        jitterMs: null,
        packetLossPct: null,
        sendBitrateKbps: null,
        recvBitrateKbps: null,
        driftMs: null,
        iceConnectionState: pc.iceConnectionState,
        dataChannelOpen: false,
        updatedAtMs: Date.now(),
      },
    };

    this.sessions.set(peerId, session);
    this.peerConnectionsView.set(peerId, pc);

    // Dual pre-negotiated DataChannels (deterministic IDs 0 and 1 across both peers)
    const reliable = pc.createDataChannel(RELIABLE_CHANNEL_LABEL, {
      ordered: true,
      negotiated: true,
      id: 0,
    });
    const fast = pc.createDataChannel(FAST_CHANNEL_LABEL, {
      ordered: false,
      maxRetransmits: 0,
      negotiated: true,
      id: 1,
    });
    session.reliableChannel = reliable;
    session.fastChannel = fast;
    this.attachDataChannelListeners(session, reliable);
    this.attachDataChannelListeners(session, fast);

    // Also handle any out-of-band DataChannels opened by remote peers
    pc.ondatachannel = (event) => {
      const ch = event.channel;
      if (ch.label === FAST_CHANNEL_LABEL) {
        session.fastChannel = ch;
      } else {
        session.reliableChannel = ch;
      }
      this.attachDataChannelListeners(session, ch);
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.callbacks.onSignal(peerId, {
          signalType: 'candidate',
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onnegotiationneeded = () => {
      void this.triggerOffer(session);
    };

    pc.oniceconnectionstatechange = () => {
      this.syncSessionStateTelemetry(session);
      if (pc.iceConnectionState === 'failed') {
        try {
          pc.restartIce?.();
        } catch {
          // Fallback handled by neutral relay bus
        }
      }
    };

    pc.onconnectionstatechange = () => {
      this.syncSessionStateTelemetry(session);
      if (pc.connectionState === 'closed') {
        this.closePeerSession(peerId);
      }
    };

    pc.ontrack = (event) => {
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      const hintedKind = session.streamKindHints.get(stream.id);
      const inferredKind: 'media' | 'voice' =
        hintedKind ?? (stream.getVideoTracks().length > 0 ? 'media' : 'voice');
      this.callbacks.onRemoteMediaStream?.(peerId, stream, inferredKind);
    };

    // Attach active local voice & media streams immediately
    if (this.localVoiceStream) {
      void this.syncStreamSlot(session, 'voice', this.localVoiceStream);
    }
    if (this.localMediaStream) {
      void this.syncStreamSlot(session, 'media', this.localMediaStream);
    }

    // Because channels are negotiated:true, kick off initial offer from impolite peer
    if (initiateIfImpolite && !polite) {
      void this.triggerOffer(session);
    }

    return session;
  }

  private tuneLocalDescription(
    description: RTCSessionDescriptionInit
  ): RTCSessionDescriptionInit {
    if (!description.sdp) return description;
    return {
      type: description.type,
      sdp: applyOpusVoiceSdpParams(description.sdp, this.opusDtxLowBandwidth),
    };
  }

  private async triggerOffer(session: PeerSession): Promise<void> {
    if (!this.active || session.makingOffer) return;
    const { pc } = session;
    if (pc.signalingState === 'closed') return;

    try {
      session.makingOffer = true;
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(this.tuneLocalDescription(offer));
      if (pc.localDescription) {
        this.callbacks.onSignal(session.peerId, {
          signalType: 'description',
          description: {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp,
          },
        });
      }
    } catch {
      // Glare or transient state transitions are resolved by Perfect Negotiation
    } finally {
      session.makingOffer = false;
    }
  }

  private attachDataChannelListeners(
    session: PeerSession,
    channel: RTCDataChannel
  ): void {
    channel.onopen = () => {
      this.syncSessionStateTelemetry(session);
      if (channel.label === RELIABLE_CHANNEL_LABEL) {
        this.callbacks.onPeerConnected?.(session.peerId);
      }
    };

    channel.onclose = () => {
      this.syncSessionStateTelemetry(session);
    };

    channel.onmessage = (event: MessageEvent<unknown>) => {
      const text = typeof event.data === 'string' ? event.data : '';
      if (!text) return;
      this.handleDataChannelMessage(session, text);
    };
  }

  private handleDataChannelMessage(session: PeerSession, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(parsed) || !isRecord(parsed.envelope)) return;

    const envelope = parsed.envelope as unknown as TransportEnvelope;
    const ttl = typeof parsed.ttl === 'number' ? parsed.ttl : 1;

    // Host-Routed Star forwarding when TTL > 1
    if (this.isHost && ttl > 1) {
      const nextTtl = ttl - 1;
      const forwarded: DataChannelWirePacket = { envelope, ttl: nextTtl };
      const serialized = JSON.stringify(forwarded);

      if (envelope.targetPeerId && envelope.targetPeerId !== this.localPeerId) {
        const target = this.sessions.get(envelope.targetPeerId);
        if (target && target.peerId !== session.peerId) {
          this.writeToSession(target, envelope.reliability, serialized);
        }
        return; // Targeted to another peer; do not deliver locally
      }

      if (!envelope.targetPeerId) {
        for (const other of this.sessions.values()) {
          if (other.peerId !== session.peerId && other.peerId !== envelope.senderPeerId) {
            this.writeToSession(other, envelope.reliability, serialized);
          }
        }
      }
    }

    if (envelope.targetPeerId && envelope.targetPeerId !== this.localPeerId) {
      return;
    }

    this.callbacks.onEnvelope({
      ...envelope,
      transport: 'webrtc-dc',
    });
  }

  private writeToSession(
    session: PeerSession,
    reliability: ChannelReliability,
    serialized: string
  ): boolean {
    const primary =
      reliability === 'unreliable-unordered'
        ? session.fastChannel
        : session.reliableChannel;
    const fallback =
      reliability === 'unreliable-unordered'
        ? session.reliableChannel
        : session.fastChannel;

    const channel =
      primary?.readyState === 'open'
        ? primary
        : fallback?.readyState === 'open'
          ? fallback
          : null;

    if (!channel) return false;
    try {
      channel.send(serialized);
      return true;
    } catch {
      return false;
    }
  }

  private async syncStreamSlot(
    session: PeerSession,
    kind: 'media' | 'voice',
    stream: MediaStream | null
  ): Promise<void> {
    const existingSenders =
      kind === 'media' ? session.mediaSenders : session.voiceSenders;

    for (const sender of existingSenders) {
      try {
        session.pc.removeTrack(sender);
      } catch {
        // Ignore if peer connection already closed
      }
    }
    existingSenders.length = 0;

    if (!stream) return;

    this.callbacks.onSignal(session.peerId, {
      signalType: 'stream-meta',
      streamId: stream.id,
      kind,
    });

    for (const track of stream.getTracks()) {
      try {
        const sender = session.pc.addTrack(track, stream);
        existingSenders.push(sender);
        if (kind === 'media' && track.kind === 'video') {
          await this.applyVideoSenderParameters(sender, this.broadcastEncoding);
        } else if (kind === 'voice' && track.kind === 'audio') {
          await this.applyVoiceSenderParameters(sender);
        }
      } catch {
        // Ignore transient track add errors on closing peer connections
      }
    }
  }

  private async applyVideoSenderParameters(
    sender: RTCRtpSender,
    options: BroadcastEncodingOptions
  ): Promise<void> {
    if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      return;
    }
    try {
      const params = sender.getParameters();
      const encodings =
        params.encodings && params.encodings.length > 0 ? [...params.encodings] : [{}];
      const primary = { ...encodings[0] };
      if (options.maxBitrateKbps !== undefined) {
        primary.maxBitrate = Math.max(250_000, Math.round(options.maxBitrateKbps * 1000));
      }
      if (options.maxFps !== undefined) {
        primary.maxFramerate = options.maxFps;
      }
      if (options.scaleResolutionDownBy !== undefined && options.scaleResolutionDownBy >= 1) {
        primary.scaleResolutionDownBy = options.scaleResolutionDownBy;
      }
      encodings[0] = primary;
      await sender.setParameters({ ...params, encodings });
    } catch {
      // Browser may reject setParameters prior to initial codec negotiation
    }
  }

  private async applyVoiceSenderParameters(sender: RTCRtpSender): Promise<void> {
    if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') {
      return;
    }
    try {
      const params = sender.getParameters();
      const encodings =
        params.encodings && params.encodings.length > 0 ? [...params.encodings] : [{}];
      encodings[0] = {
        ...encodings[0],
        maxBitrate: 48_000,
      };
      await sender.setParameters({ ...params, encodings });
    } catch {
      // Safe fallback when sender parameters are not yet mutable
    }
  }

  private async flushPendingCandidates(session: PeerSession): Promise<void> {
    if (session.pendingCandidates.length === 0) return;
    const queued = session.pendingCandidates.splice(0, session.pendingCandidates.length);
    for (const candidate of queued) {
      try {
        await session.pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale candidates
      }
    }
  }

  private syncSessionStateTelemetry(session: PeerSession): void {
    const dcOpen =
      session.reliableChannel?.readyState === 'open' ||
      session.fastChannel?.readyState === 'open';
    const currentRoute: ConnectionRoute = dcOpen
      ? session.telemetry.route === 'disconnected'
        ? 'direct-p2p'
        : session.telemetry.route
      : 'disconnected';

    session.telemetry = {
      ...session.telemetry,
      iceConnectionState: session.pc.iceConnectionState,
      dataChannelOpen: dcOpen,
      route: currentRoute,
      updatedAtMs: Date.now(),
    };
    this.callbacks.onStateChange?.();
  }

  private async collectPeerStats(
    session: PeerSession,
    nowMs: number
  ): Promise<PeerNetTelemetry> {
    const dcOpen =
      session.reliableChannel?.readyState === 'open' ||
      session.fastChannel?.readyState === 'open';

    let rttMs: number | null = null;
    let jitterMs: number | null = null;
    let packetLossPct: number | null = null;
    let sendBitrateKbps: number | null = null;
    let recvBitrateKbps: number | null = null;
    let route: ConnectionRoute = dcOpen ? 'direct-p2p' : 'disconnected';

    if (typeof session.pc.getStats === 'function') {
      try {
        const report = await session.pc.getStats();
        const localCandidates = new Map<string, string>();
        const remoteCandidates = new Map<string, string>();
        let selectedPairId: string | null = null;
        let selectedPair: Record<string, unknown> | null = null;
        let fallbackSucceededPair: Record<string, unknown> | null = null;

        let totalBytesSent = 0;
        let totalBytesReceived = 0;
        let hasPairByteCounters = false;
        let totalPacketsReceived = 0;
        let totalPacketsLost = 0;
        let maxJitterSec: number | null = null;

        report.forEach((rawStat: unknown) => {
          if (!isRecord(rawStat) || typeof rawStat.type !== 'string') return;
          const stat = rawStat;

          if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') {
            selectedPairId = stat.selectedCandidatePairId;
          } else if (
            stat.type === 'local-candidate' &&
            typeof stat.id === 'string' &&
            typeof stat.candidateType === 'string'
          ) {
            localCandidates.set(stat.id, stat.candidateType);
          } else if (
            stat.type === 'remote-candidate' &&
            typeof stat.id === 'string' &&
            typeof stat.candidateType === 'string'
          ) {
            remoteCandidates.set(stat.id, stat.candidateType);
          } else if (stat.type === 'candidate-pair') {
            if (selectedPairId && stat.id === selectedPairId) {
              selectedPair = stat;
            } else if (stat.nominated === true && stat.state === 'succeeded') {
              fallbackSucceededPair = stat;
            } else if (!fallbackSucceededPair && stat.state === 'succeeded') {
              fallbackSucceededPair = stat;
            }
          } else if (stat.type === 'inbound-rtp' || stat.type === 'remote-inbound-rtp') {
            if (typeof stat.jitter === 'number' && Number.isFinite(stat.jitter)) {
              maxJitterSec =
                maxJitterSec === null ? stat.jitter : Math.max(maxJitterSec, stat.jitter);
            }
            if (typeof stat.packetsReceived === 'number') {
              totalPacketsReceived += stat.packetsReceived;
            }
            if (typeof stat.packetsLost === 'number' && stat.packetsLost > 0) {
              totalPacketsLost += stat.packetsLost;
            }
            if (
              stat.type === 'remote-inbound-rtp' &&
              rttMs === null &&
              typeof stat.roundTripTime === 'number' &&
              Number.isFinite(stat.roundTripTime)
            ) {
              rttMs = Math.max(0, Math.round(stat.roundTripTime * 1000));
            }
          } else if (stat.type === 'data-channel') {
            if (typeof stat.bytesSent === 'number') totalBytesSent += stat.bytesSent;
            if (typeof stat.bytesReceived === 'number') totalBytesReceived += stat.bytesReceived;
          }
        });

        const activePair = (selectedPair ?? fallbackSucceededPair) as Record<
          string,
          unknown
        > | null;

        if (activePair) {
          if (
            typeof activePair.currentRoundTripTime === 'number' &&
            Number.isFinite(activePair.currentRoundTripTime)
          ) {
            rttMs = Math.max(0, Math.round(activePair.currentRoundTripTime * 1000));
          }
          if (
            typeof activePair.bytesSent === 'number' &&
            typeof activePair.bytesReceived === 'number'
          ) {
            totalBytesSent = activePair.bytesSent;
            totalBytesReceived = activePair.bytesReceived;
            hasPairByteCounters = true;
          }
          const localType =
            typeof activePair.localCandidateId === 'string'
              ? localCandidates.get(activePair.localCandidateId)
              : undefined;
          const remoteType =
            typeof activePair.remoteCandidateId === 'string'
              ? remoteCandidates.get(activePair.remoteCandidateId)
              : undefined;

          if (localType === 'relay' || remoteType === 'relay') {
            route = 'turn-relay';
          } else if (localType === 'host' && remoteType === 'host') {
            route = 'lan-host';
          } else if (localType || remoteType) {
            route = 'direct-p2p';
          }
        }

        if (maxJitterSec !== null) {
          jitterMs = Math.max(0, Math.round(maxJitterSec * 1000));
        }

        const totalPackets = totalPacketsReceived + totalPacketsLost;
        if (totalPackets > 0) {
          packetLossPct = Math.round((totalPacketsLost / totalPackets) * 1000) / 10;
        }

        if (hasPairByteCounters || totalBytesSent > 0 || totalBytesReceived > 0) {
          if (session.prevStats && nowMs > session.prevStats.timestampMs) {
            const elapsedMs = nowMs - session.prevStats.timestampMs;
            const sentDelta = Math.max(0, totalBytesSent - session.prevStats.bytesSent);
            const recvDelta = Math.max(
              0,
              totalBytesReceived - session.prevStats.bytesReceived
            );
            sendBitrateKbps = Math.round(((sentDelta * 8) / elapsedMs) * 10) / 10;
            recvBitrateKbps = Math.round(((recvDelta * 8) / elapsedMs) * 10) / 10;
          }
          session.prevStats = {
            timestampMs: nowMs,
            bytesSent: totalBytesSent,
            bytesReceived: totalBytesReceived,
          };
        }
      } catch {
        // Ignore transient getStats errors on closing peer connections
      }
    }

    return {
      peerId: session.peerId,
      route,
      transport: 'webrtc-dc',
      rttMs,
      jitterMs,
      packetLossPct,
      sendBitrateKbps,
      recvBitrateKbps,
      driftMs: session.telemetry.driftMs,
      iceConnectionState: session.pc.iceConnectionState,
      dataChannelOpen: dcOpen,
      updatedAtMs: nowMs,
    };
  }
}
