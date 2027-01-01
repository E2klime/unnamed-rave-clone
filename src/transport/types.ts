export type TransportId =
  | 'webrtc-dc'
  | 'nostr-e2ee'
  | 'matrix-optional'
  | 'tracker-wss'
  | 'twitch-irc-overlay'
  | 'ws-signaling';

export type ChannelReliability = 'reliable-ordered' | 'unreliable-unordered';

export type TopologyMode = 'mesh' | 'host-star';

export type ConnectionRoute =
  | 'lan-host'
  | 'direct-p2p'
  | 'turn-relay'
  | 'neutral-relay'
  | 'ws-signaling'
  | 'disconnected';

export interface DerivedRoomKeys {
  readonly roomId: string;
  /** Opaque hex topic derived via HKDF-SHA256 for zero-knowledge discovery */
  readonly publicTopicId: string;
  /** AES-256-GCM CryptoKey for end-to-end encrypted payloads */
  readonly cipherKey: CryptoKey;
  readonly rawCipherKeyBytes: Uint8Array;
}

export interface EncryptedPayload {
  readonly v: 1;
  /** Base64URL-encoded 12-byte AES-GCM IV */
  readonly iv: string;
  /** Base64URL-encoded AES-256-GCM ciphertext + auth tag */
  readonly ct: string;
  /** Optional Base64URL-encoded additional authenticated data */
  readonly aad?: string;
}

export type TransportMessageKind =
  | 'room-snapshot'
  | 'room-action'
  | 'sync-probe'
  | 'sync-reply'
  | 'chat-message'
  | 'reaction'
  | 'voice-activity'
  | 'presence-beacon'
  | 'subtitle-share'
  | 'peer-knock'
  | 'peer-knock-decision'
  | 'host-heartbeat'
  | 'webrtc-signal';

export interface TransportEnvelope<TPayload = unknown> {
  readonly id: string;
  readonly kind: TransportMessageKind;
  readonly roomId: string;
  readonly senderPeerId: string;
  readonly targetPeerId?: string;
  readonly lamport: number;
  readonly sentAtMs: number;
  readonly reliability: ChannelReliability;
  readonly transport?: TransportId;
  readonly payload: TPayload;
  readonly signatureHex?: string;
}

export interface PeerNetTelemetry {
  readonly peerId: string;
  readonly displayName?: string;
  readonly route: ConnectionRoute;
  readonly transport: TransportId;
  readonly rttMs: number | null;
  readonly jitterMs: number | null;
  readonly packetLossPct: number | null;
  readonly sendBitrateKbps: number | null;
  readonly recvBitrateKbps: number | null;
  readonly driftMs: number | null;
  readonly iceConnectionState: RTCIceConnectionState | 'none';
  readonly dataChannelOpen: boolean;
  readonly updatedAtMs: number;
}

export interface RelayHealth {
  readonly transportId: TransportId;
  readonly url: string;
  readonly status: 'connecting' | 'connected' | 'degraded' | 'disconnected' | 'disabled';
  readonly rttMs: number | null;
  readonly lastEventAtMs: number | null;
  readonly error?: string;
}

export interface StreamChatMessage {
  readonly id: string;
  readonly source: 'twitch';
  readonly channel: string;
  readonly author: string;
  readonly authorColor?: string;
  readonly badges: readonly string[];
  readonly text: string;
  readonly timestampMs: number;
}

export interface CustomIceServer {
  readonly id: string;
  readonly urls: string | readonly string[];
  readonly username?: string;
  readonly credential?: string;
}

export interface MatrixBridgeConfig {
  readonly enabled: boolean;
  readonly homeserverUrl: string;
  readonly roomIdOrAlias: string;
  readonly accessToken?: string;
  readonly userId?: string;
}

export interface NetworkUserConfig {
  readonly signalingMode: 'hybrid' | 'serverless' | 'micro-ws';
  readonly signalingServerUrl: string;
  readonly enableMicroSignaling: boolean;
  readonly nostrRelays: readonly string[];
  readonly enableNostr: boolean;
  readonly trackerUrls: readonly string[];
  readonly enableTrackerFallback: boolean;
  readonly forceRelayFallback: boolean;
  readonly customIceServers: readonly CustomIceServer[];
  readonly matrix: MatrixBridgeConfig;
}

export interface TransportHealthSummary {
  readonly topology: TopologyMode;
  readonly activePrimaryTransport: TransportId | 'none';
  readonly selfRoute: ConnectionRoute;
  readonly connectedP2PPeers: number;
  readonly totalKnownPeers: number;
  readonly relays: readonly RelayHealth[];
  readonly peers: readonly PeerNetTelemetry[];
  readonly isServerlessOnly: boolean;
  readonly relayFallbackForced: boolean;
}

export interface TransportBusConnectParams {
  readonly roomId: string;
  readonly roomSecret: string;
  readonly localPeerId: string;
  readonly isHost: boolean;
  readonly telegramInitDataRaw?: string;
  readonly networkConfig: NetworkUserConfig;
}

export interface TransportBus {
  connect(params: TransportBusConnectParams): Promise<DerivedRoomKeys>;
  disconnect(): Promise<void>;
  updateRole(isHost: boolean, knownPeerIds?: readonly string[]): void;
  updateNetworkConfig(config: NetworkUserConfig): Promise<void>;
  send<TPayload>(
    envelope: Omit<
      TransportEnvelope<TPayload>,
      'id' | 'roomId' | 'senderPeerId' | 'sentAtMs' | 'transport'
    >
  ): Promise<void>;
  forceRelayFallback(enabled: boolean): void;
  setLocalMediaStream(stream: MediaStream | null): Promise<void>;
  setLocalVoiceStream(stream: MediaStream | null): Promise<void>;
  getPeerConnections(): ReadonlyMap<string, RTCPeerConnection>;
  getHealthSummary(): TransportHealthSummary;
  collectTelemetry(): Promise<TransportHealthSummary>;
  onEnvelope(cb: (envelope: TransportEnvelope) => void): () => void;
  onHealthChange(cb: (summary: TransportHealthSummary) => void): () => void;
  onPeerJoin(cb: (peerId: string) => void): () => void;
  onPeerLeave(cb: (peerId: string) => void): () => void;
  onRemoteMediaStream(
    cb: (peerId: string, stream: MediaStream, kind: 'media' | 'voice') => void
  ): () => void;
  connectStreamChat(channel: string, oauthToken?: string, username?: string): Promise<void>;
  disconnectStreamChat(): void;
  onStreamChatMessage(cb: (msg: StreamChatMessage) => void): () => void;
}
