import { decryptPayload, encryptPayload, isEncryptedPayload } from './crypto';
import type { DerivedRoomKeys, EncryptedPayload, TransportEnvelope } from './types';

interface LocalBroadcastWirePacket {
  readonly v: 1;
  readonly topicId: string;
  readonly senderPeerId: string;
  readonly kind: 'envelope' | 'hello' | 'bye';
  readonly encrypted?: EncryptedPayload;
  readonly sentAtMs: number;
}

export interface LocalBroadcastCallbacks {
  readonly onEnvelope: (envelope: TransportEnvelope) => void;
  readonly onPeerDiscovered: (peerId: string) => void;
  readonly onPeerLeft: (peerId: string) => void;
}

/**
 * Same-origin BroadcastChannel(publicTopicId) lane delivering <25 ms
 * zero-network WebRTC handshakes and real-time fallback across browser tabs.
 * All application envelopes remain AES-256-GCM encrypted using roomCipherKey.
 */
export class LocalBroadcastTransport {
  private channel: BroadcastChannel | null = null;
  private keys: DerivedRoomKeys | null = null;
  private localPeerId = '';
  private readonly callbacks: LocalBroadcastCallbacks;
  private readonly knownPeers = new Set<string>();
  private connected = false;

  constructor(callbacks: LocalBroadcastCallbacks) {
    this.callbacks = callbacks;
  }

  public isSupported(): boolean {
    return typeof globalThis.BroadcastChannel === 'function';
  }

  public isConnected(): boolean {
    return this.connected;
  }

  public connect(keys: DerivedRoomKeys, localPeerId: string): void {
    this.disconnect();
    if (!this.isSupported()) return;

    this.keys = keys;
    this.localPeerId = localPeerId;

    const channelName = `kadr:v1:${keys.publicTopicId}`;
    const channel = new BroadcastChannel(channelName);
    this.channel = channel;
    this.connected = true;

    channel.onmessage = (event: MessageEvent<unknown>) => {
      void this.handleMessage(event.data);
    };

    this.postControl('hello');
  }

  public async sendEnvelope(envelope: TransportEnvelope): Promise<void> {
    if (!this.channel || !this.keys || !this.connected) return;
    const encrypted = await encryptPayload(
      this.keys.cipherKey,
      envelope,
      this.keys.publicTopicId
    );
    const packet: LocalBroadcastWirePacket = {
      v: 1,
      topicId: this.keys.publicTopicId,
      senderPeerId: this.localPeerId,
      kind: 'envelope',
      encrypted,
      sentAtMs: Date.now(),
    };
    try {
      this.channel.postMessage(packet);
    } catch {
      // Channel may already be closing
    }
  }

  public disconnect(): void {
    if (this.channel && this.connected && this.keys) {
      this.postControl('bye');
    }
    if (this.channel) {
      this.channel.onmessage = null;
      try {
        this.channel.close();
      } catch {
        // Ignore close errors
      }
      this.channel = null;
    }
    this.connected = false;
    this.knownPeers.clear();
    this.keys = null;
  }

  private postControl(kind: 'hello' | 'bye'): void {
    if (!this.channel || !this.keys) return;
    const packet: LocalBroadcastWirePacket = {
      v: 1,
      topicId: this.keys.publicTopicId,
      senderPeerId: this.localPeerId,
      kind,
      sentAtMs: Date.now(),
    };
    try {
      this.channel.postMessage(packet);
    } catch {
      // Ignore closed channel
    }
  }

  private async handleMessage(raw: unknown): Promise<void> {
    if (!this.keys || !this.connected) return;
    if (!raw || typeof raw !== 'object') return;
    const packet = raw as Partial<LocalBroadcastWirePacket>;

    if (
      packet.v !== 1 ||
      packet.topicId !== this.keys.publicTopicId ||
      typeof packet.senderPeerId !== 'string' ||
      packet.senderPeerId === this.localPeerId
    ) {
      return;
    }

    if (packet.kind === 'hello') {
      const isNew = !this.knownPeers.has(packet.senderPeerId);
      this.knownPeers.add(packet.senderPeerId);
      if (isNew) {
        this.postControl('hello');
        this.callbacks.onPeerDiscovered(packet.senderPeerId);
      }
      return;
    }

    if (packet.kind === 'bye') {
      if (this.knownPeers.delete(packet.senderPeerId)) {
        this.callbacks.onPeerLeft(packet.senderPeerId);
      }
      return;
    }

    if (packet.kind === 'envelope' && isEncryptedPayload(packet.encrypted)) {
      if (!this.knownPeers.has(packet.senderPeerId)) {
        this.knownPeers.add(packet.senderPeerId);
        this.callbacks.onPeerDiscovered(packet.senderPeerId);
      }
      try {
        const envelope = await decryptPayload<TransportEnvelope>(
          this.keys.cipherKey,
          packet.encrypted,
          this.keys.publicTopicId
        );
        if (envelope.targetPeerId && envelope.targetPeerId !== this.localPeerId) {
          return;
        }
        this.callbacks.onEnvelope({
          ...envelope,
          transport: envelope.transport ?? 'ws-signaling',
        });
      } catch {
        // Ciphertext failed authentication or belongs to different secret
      }
    }
  }
}
