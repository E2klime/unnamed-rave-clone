import type { ClientSignalMessage, ServerSignalMessage } from '../../server/types';
import { decryptPayload, encryptPayload, isEncryptedPayload } from './crypto';
import type { DerivedRoomKeys, RelayHealth, TransportEnvelope } from './types';

export interface WsSignalingCallbacks {
  readonly onEnvelope: (envelope: TransportEnvelope) => void;
  readonly onPeerJoined: (peerId: string, telegramVerified: boolean) => void;
  readonly onPeerLeft: (peerId: string) => void;
  readonly onLocalTelegramVerified?: (verified: boolean, telegramUserId?: number) => void;
  readonly onHealthChange?: (health: RelayHealth) => void;
}

export interface WsSignalingConnectOptions {
  readonly url: string;
  readonly keys: DerivedRoomKeys;
  readonly localPeerId: string;
  readonly telegramInitDataRaw?: string;
}

/**
 * Optional micro-WebSocket signaling client speaking `server/types.ts`.
 * Every relayed `signal` and `broadcast` body is AES-256-GCM encrypted with `roomCipherKey`
 * so the stateless signaling server never inspects room chat, SDP, or state.
 */
export class WsSignalingTransport {
  private ws: WebSocket | null = null;
  private options: WsSignalingConnectOptions | null = null;
  private shouldReconnect = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private joined = false;
  private health: RelayHealth = {
    transportId: 'ws-signaling',
    url: '',
    status: 'disabled',
    rttMs: null,
    lastEventAtMs: null,
  };
  private readonly callbacks: WsSignalingCallbacks;

  constructor(callbacks: WsSignalingCallbacks) {
    this.callbacks = callbacks;
  }

  public getHealth(): RelayHealth {
    return this.health;
  }

  public isConnected(): boolean {
    return this.joined && this.ws?.readyState === WebSocket.OPEN;
  }

  public connect(options: WsSignalingConnectOptions): void {
    this.disconnect();
    const trimmedUrl = options.url.trim();
    if (!trimmedUrl) {
      this.updateHealth({ url: '', status: 'disabled', rttMs: null, error: undefined });
      return;
    }

    this.options = { ...options, url: trimmedUrl };
    this.shouldReconnect = true;
    this.reconnectAttempt = 0;

    if (typeof globalThis.WebSocket !== 'function') {
      this.updateHealth({
        url: trimmedUrl,
        status: 'disconnected',
        error: 'WebSocket API unavailable',
      });
      return;
    }

    this.openSocket();
  }

  public async sendEnvelope(envelope: TransportEnvelope): Promise<boolean> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.joined || !this.options) {
      return false;
    }

    const encrypted = await encryptPayload(
      this.options.keys.cipherKey,
      envelope,
      this.options.keys.publicTopicId
    );

    const wireMessage: ClientSignalMessage = envelope.targetPeerId
      ? {
          type: 'signal',
          roomId: this.options.keys.roomId,
          fromPeerId: this.options.localPeerId,
          toPeerId: envelope.targetPeerId,
          data: encrypted,
        }
      : {
          type: 'broadcast',
          roomId: this.options.keys.roomId,
          fromPeerId: this.options.localPeerId,
          data: encrypted,
        };

    try {
      this.ws.send(JSON.stringify(wireMessage));
      return true;
    } catch {
      return false;
    }
  }

  public disconnect(): void {
    this.shouldReconnect = false;
    this.joined = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      if (this.ws.readyState === WebSocket.OPEN && this.options) {
        const leaveMsg: ClientSignalMessage = {
          type: 'leave',
          roomId: this.options.keys.roomId,
          peerId: this.options.localPeerId,
        };
        try {
          this.ws.send(JSON.stringify(leaveMsg));
        } catch {
          // Ignore send failure during teardown
        }
      }
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.options = null;
    this.updateHealth({ status: 'disabled', rttMs: null, error: undefined });
  }

  private openSocket(): void {
    if (!this.options) return;
    const { url, keys, localPeerId, telegramInitDataRaw } = this.options;
    this.updateHealth({ url, status: 'connecting', error: undefined });

    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (err) {
      this.updateHealth({
        url,
        status: 'disconnected',
        error: err instanceof Error ? err.message : 'Failed to open signaling socket',
      });
      this.scheduleReconnect();
      return;
    }

    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectAttempt = 0;

      const joinMessage: ClientSignalMessage = {
        type: 'join',
        roomId: keys.roomId,
        topicId: keys.publicTopicId,
        peerId: localPeerId,
        ...(telegramInitDataRaw ? { initDataRaw: telegramInitDataRaw } : {}),
      };
      ws.send(JSON.stringify(joinMessage));
      this.startPingLoop();
    };

    ws.onmessage = (event: MessageEvent<unknown>) => {
      if (this.ws !== ws) return;
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
      void this.handleServerMessage(raw);
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.updateHealth({
        status: 'degraded',
        error: 'Signaling server unavailable (serverless fallback active)',
      });
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.joined = false;
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (this.shouldReconnect) {
        this.updateHealth({ status: 'disconnected' });
        this.scheduleReconnect();
      }
    };
  }

  private async handleServerMessage(raw: string): Promise<void> {
    if (!this.options) return;
    let parsed: ServerSignalMessage;
    try {
      parsed = JSON.parse(raw) as ServerSignalMessage;
    } catch {
      return;
    }

    const nowMs = Date.now();

    switch (parsed.type) {
      case 'joined': {
        this.joined = true;
        this.updateHealth({
          status: 'connected',
          lastEventAtMs: nowMs,
          error: undefined,
        });
        this.callbacks.onLocalTelegramVerified?.(
          parsed.telegramVerified,
          parsed.telegramUserId
        );
        for (const peerId of parsed.peers) {
          if (peerId !== this.options.localPeerId) {
            this.callbacks.onPeerJoined(peerId, false);
          }
        }
        break;
      }

      case 'peer-joined': {
        this.updateHealth({ lastEventAtMs: nowMs });
        if (parsed.peerId !== this.options.localPeerId) {
          this.callbacks.onPeerJoined(parsed.peerId, parsed.telegramVerified);
        }
        break;
      }

      case 'peer-left': {
        this.updateHealth({ lastEventAtMs: nowMs });
        this.callbacks.onPeerLeft(parsed.peerId);
        break;
      }

      case 'pong': {
        const rttMs = Math.max(0, Math.round(nowMs - parsed.ts));
        this.updateHealth({
          status: this.joined ? 'connected' : this.health.status,
          rttMs,
          lastEventAtMs: nowMs,
        });
        break;
      }

      case 'signal':
      case 'broadcast': {
        this.updateHealth({ lastEventAtMs: nowMs });
        if (!isEncryptedPayload(parsed.data)) return;
        try {
          const envelope = await decryptPayload<TransportEnvelope>(
            this.options.keys.cipherKey,
            parsed.data,
            this.options.keys.publicTopicId
          );
          if (envelope.senderPeerId === this.options.localPeerId) return;
          if (envelope.targetPeerId && envelope.targetPeerId !== this.options.localPeerId) {
            return;
          }
          this.callbacks.onEnvelope({
            ...envelope,
            transport: 'ws-signaling',
          });
        } catch {
          // Reject tampered or mismatched-key payloads silently
        }
        break;
      }

      case 'error': {
        this.updateHealth({
          status: 'degraded',
          error: `${parsed.code}: ${parsed.message}`,
          lastEventAtMs: nowMs,
        });
        break;
      }
    }
  }

  private startPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
    }
    const sendPing = () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const msg: ClientSignalMessage = { type: 'ping', ts: Date.now() };
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        // Ignore transient write failures
      }
    };
    sendPing();
    this.pingTimer = setInterval(sendPing, 12_000);
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect || this.reconnectTimer !== null) return;
    const delayMs = Math.min(20_000, 1_500 * 2 ** this.reconnectAttempt);
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect) {
        this.openSocket();
      }
    }, delayMs);
  }

  private updateHealth(patch: Partial<RelayHealth>): void {
    this.health = { ...this.health, ...patch };
    this.callbacks.onHealthChange?.(this.health);
  }
}
