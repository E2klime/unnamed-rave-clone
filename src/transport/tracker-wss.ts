import { sha256 } from '@noble/hashes/sha256';
import {
  decryptPayload,
  deriveTrackerInfoHashHex,
  encryptPayload,
  generateMessageId,
  hexToBytes,
  isEncryptedPayload,
  utf8ToBytes,
} from './crypto';
import type { DerivedRoomKeys, RelayHealth, TransportEnvelope } from './types';

const KADR_TRACKER_SDP_PREFIX = 'v=0\r\no=kadr-e2ee 0 0 IN IP4 127.0.0.1\r\ns=';

/**
 * Encodes a 20-byte (40-hex-char) SHA-1/HKDF info_hash into the 20-char Latin-1
 * binary string expected by WebTorrent WSS trackers (`bittorrent-tracker` spec).
 */
export function hexToBinary20(hex40: string): string {
  const bytes = hexToBytes(hex40.slice(0, 40));
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

export function deriveTrackerPeerId(localPeerId: string): string {
  const digest = sha256(utf8ToBytes(`kadr:tracker-peer:${localPeerId}`));
  let out = '-KD0100-';
  for (let i = 0; i < 12; i += 1) {
    out += String.fromCharCode(33 + (digest[i]! % 90));
  }
  return out;
}

interface TrackerOfferPayload {
  readonly offer_id: string;
  readonly offer: {
    readonly type: 'offer';
    readonly sdp: string;
  };
}

interface TrackerIncomingMessage {
  readonly action?: string;
  readonly info_hash?: string;
  readonly peer_id?: string;
  readonly offer_id?: string;
  readonly interval?: number;
  readonly offer?: { readonly type?: string; readonly sdp?: string };
  readonly answer?: { readonly type?: string; readonly sdp?: string };
  readonly 'failure reason'?: string;
}

interface TrackerConnection {
  readonly url: string;
  ws: WebSocket | null;
  announceSentAtMs: number | null;
  announceIntervalMs: number;
  reannounceTimer: ReturnType<typeof setInterval> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
  health: RelayHealth;
}

export interface TrackerWssCallbacks {
  readonly onEnvelope: (envelope: TransportEnvelope) => void;
  readonly onHealthChange?: (relays: readonly RelayHealth[]) => void;
}

export interface TrackerWssConnectOptions {
  readonly trackerUrls: readonly string[];
  readonly keys: DerivedRoomKeys;
  readonly localPeerId: string;
}

/**
 * Serverless WebTorrent WSS tracker signaling fallback (`announce` over WSS)
 * keyed by a 20-byte `info_hash` derived from `publicTopicId`.
 * All exchanged envelopes are wrapped in AES-256-GCM inside tracker SDP offers/answers.
 */
export class TrackerWssTransport {
  private readonly callbacks: TrackerWssCallbacks;
  private readonly connections = new Map<string, TrackerConnection>();
  private readonly peerTrackerIdMap = new Map<string, string>(); // kadrPeerId -> tracker peer_id
  private keys: DerivedRoomKeys | null = null;
  private localPeerId = '';
  private infoHashBinary = '';
  private trackerPeerId = '';
  private active = false;

  constructor(callbacks: TrackerWssCallbacks) {
    this.callbacks = callbacks;
  }

  public getRelayHealth(): readonly RelayHealth[] {
    return Array.from(this.connections.values()).map((c) => c.health);
  }

  public hasConnectedTracker(): boolean {
    for (const c of this.connections.values()) {
      if (c.ws?.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  public connect(options: TrackerWssConnectOptions): void {
    this.disconnect();
    this.keys = options.keys;
    this.localPeerId = options.localPeerId;
    this.infoHashBinary = hexToBinary20(deriveTrackerInfoHashHex(options.keys.publicTopicId));
    this.trackerPeerId = deriveTrackerPeerId(options.localPeerId);
    this.active = true;

    const uniqueUrls = Array.from(
      new Set(
        options.trackerUrls
          .map((u) => u.trim())
          .filter((u) => u.startsWith('wss://') || u.startsWith('ws://'))
      )
    );

    if (typeof globalThis.WebSocket !== 'function') {
      for (const url of uniqueUrls) {
        this.connections.set(url, {
          url,
          ws: null,
          announceSentAtMs: null,
          announceIntervalMs: 30_000,
          reannounceTimer: null,
          reconnectTimer: null,
          reconnectAttempt: 0,
          health: {
            transportId: 'tracker-wss',
            url,
            status: 'disconnected',
            rttMs: null,
            lastEventAtMs: null,
            error: 'WebSocket API unavailable',
          },
        });
      }
      this.emitHealth();
      return;
    }

    for (const url of uniqueUrls) {
      const conn: TrackerConnection = {
        url,
        ws: null,
        announceSentAtMs: null,
        announceIntervalMs: 30_000,
        reannounceTimer: null,
        reconnectTimer: null,
        reconnectAttempt: 0,
        health: {
          transportId: 'tracker-wss',
          url,
          status: 'connecting',
          rttMs: null,
          lastEventAtMs: null,
        },
      };
      this.connections.set(url, conn);
      this.openTracker(conn);
    }
    this.emitHealth();
  }

  /**
   * Publishes an encrypted Kadr signaling envelope through connected WebTorrent trackers.
   */
  public async sendEnvelope(envelope: TransportEnvelope): Promise<number> {
    if (!this.active || !this.keys) return 0;

    const encrypted = await encryptPayload(
      this.keys.cipherKey,
      envelope,
      this.keys.publicTopicId
    );
    const wrappedSdp = `${KADR_TRACKER_SDP_PREFIX}${JSON.stringify(encrypted)}\r\n`;

    const targetTrackerPeerId = envelope.targetPeerId
      ? this.peerTrackerIdMap.get(envelope.targetPeerId)
      : undefined;

    let sent = 0;
    for (const conn of this.connections.values()) {
      if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN) continue;
      try {
        if (targetTrackerPeerId) {
          conn.ws.send(
            JSON.stringify({
              action: 'announce',
              info_hash: this.infoHashBinary,
              peer_id: this.trackerPeerId,
              to_peer_id: targetTrackerPeerId,
              offer_id: generateMessageId().slice(0, 16),
              answer: {
                type: 'answer',
                sdp: wrappedSdp,
              },
            })
          );
        } else {
          const offers: TrackerOfferPayload[] = [
            {
              offer_id: generateMessageId().slice(0, 16),
              offer: {
                type: 'offer',
                sdp: wrappedSdp,
              },
            },
          ];
          conn.ws.send(
            JSON.stringify({
              action: 'announce',
              info_hash: this.infoHashBinary,
              peer_id: this.trackerPeerId,
              numwant: 6,
              uploaded: 0,
              downloaded: 0,
              left: 1,
              offers,
            })
          );
        }
        sent += 1;
      } catch {
        // Ignore transient write errors
      }
    }
    return sent;
  }

  public disconnect(): void {
    this.active = false;
    for (const conn of this.connections.values()) {
      if (conn.reannounceTimer !== null) {
        clearInterval(conn.reannounceTimer);
        conn.reannounceTimer = null;
      }
      if (conn.reconnectTimer !== null) {
        clearTimeout(conn.reconnectTimer);
        conn.reconnectTimer = null;
      }
      if (conn.ws) {
        if (conn.ws.readyState === WebSocket.OPEN && this.infoHashBinary) {
          try {
            conn.ws.send(
              JSON.stringify({
                action: 'announce',
                event: 'stopped',
                info_hash: this.infoHashBinary,
                peer_id: this.trackerPeerId,
                uploaded: 0,
                downloaded: 0,
                left: 0,
              })
            );
          } catch {
            // Ignore
          }
        }
        conn.ws.onopen = null;
        conn.ws.onmessage = null;
        conn.ws.onerror = null;
        conn.ws.onclose = null;
        try {
          conn.ws.close();
        } catch {
          // Ignore
        }
        conn.ws = null;
      }
    }
    this.connections.clear();
    this.peerTrackerIdMap.clear();
    this.keys = null;
    this.emitHealth();
  }

  private openTracker(conn: TrackerConnection): void {
    if (!this.active || !this.keys) return;
    conn.health = { ...conn.health, status: 'connecting', error: undefined };
    this.emitHealth();

    let ws: WebSocket;
    try {
      ws = new WebSocket(conn.url);
    } catch (err) {
      conn.health = {
        ...conn.health,
        status: 'disconnected',
        error: err instanceof Error ? err.message : 'Failed to connect tracker',
      };
      this.emitHealth();
      this.scheduleReconnect(conn);
      return;
    }

    conn.ws = ws;

    ws.onopen = () => {
      if (conn.ws !== ws || !this.active) return;
      conn.reconnectAttempt = 0;
      this.sendAnnounce(conn, 'started');
      this.resetReannounceTimer(conn);
    };

    ws.onmessage = (event: MessageEvent<unknown>) => {
      if (conn.ws !== ws || !this.active) return;
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
      void this.handleMessage(conn, raw);
    };

    ws.onerror = () => {
      if (conn.ws !== ws) return;
      conn.health = { ...conn.health, status: 'degraded', error: 'Tracker socket error' };
      this.emitHealth();
    };

    ws.onclose = () => {
      if (conn.ws !== ws) return;
      conn.ws = null;
      if (conn.reannounceTimer !== null) {
        clearInterval(conn.reannounceTimer);
        conn.reannounceTimer = null;
      }
      if (this.active) {
        conn.health = { ...conn.health, status: 'disconnected' };
        this.emitHealth();
        this.scheduleReconnect(conn);
      }
    };
  }

  private sendAnnounce(conn: TrackerConnection, event?: 'started' | 'stopped'): void {
    if (!conn.ws || conn.ws.readyState !== WebSocket.OPEN || !this.keys) return;
    conn.announceSentAtMs = performance.now();
    const payload = {
      action: 'announce',
      info_hash: this.infoHashBinary,
      peer_id: this.trackerPeerId,
      numwant: 10,
      uploaded: 0,
      downloaded: 0,
      left: 1,
      ...(event ? { event } : {}),
    };
    try {
      conn.ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors
    }
  }

  private resetReannounceTimer(conn: TrackerConnection): void {
    if (conn.reannounceTimer !== null) {
      clearInterval(conn.reannounceTimer);
    }
    conn.reannounceTimer = setInterval(() => {
      if (this.active) {
        this.sendAnnounce(conn);
      }
    }, conn.announceIntervalMs);
  }

  private async handleMessage(conn: TrackerConnection, raw: string): Promise<void> {
    if (!this.keys) return;
    let parsed: TrackerIncomingMessage;
    try {
      parsed = JSON.parse(raw) as TrackerIncomingMessage;
    } catch {
      return;
    }

    const nowMs = Date.now();
    if (parsed['failure reason']) {
      conn.health = {
        ...conn.health,
        status: 'degraded',
        error: parsed['failure reason'],
        lastEventAtMs: nowMs,
      };
      this.emitHealth();
      return;
    }

    if (conn.announceSentAtMs !== null && parsed.action === 'announce') {
      const rttMs = Math.max(1, Math.round(performance.now() - conn.announceSentAtMs));
      conn.announceSentAtMs = null;
      conn.health = {
        ...conn.health,
        status: 'connected',
        rttMs,
        lastEventAtMs: nowMs,
        error: undefined,
      };
      if (typeof parsed.interval === 'number' && Number.isFinite(parsed.interval)) {
        const clampedMs = Math.max(15_000, Math.min(60_000, parsed.interval * 1000));
        if (clampedMs !== conn.announceIntervalMs) {
          conn.announceIntervalMs = clampedMs;
          this.resetReannounceTimer(conn);
        }
      }
      this.emitHealth();
    } else {
      conn.health = {
        ...conn.health,
        status: 'connected',
        lastEventAtMs: nowMs,
      };
    }

    const sdp = parsed.offer?.sdp ?? parsed.answer?.sdp;
    if (!sdp || !sdp.startsWith(KADR_TRACKER_SDP_PREFIX)) return;

    const encodedBody = sdp.slice(KADR_TRACKER_SDP_PREFIX.length).trim();
    let encryptedCandidate: unknown;
    try {
      encryptedCandidate = JSON.parse(encodedBody);
    } catch {
      return;
    }
    if (!isEncryptedPayload(encryptedCandidate)) return;

    try {
      const envelope = await decryptPayload<TransportEnvelope>(
        this.keys.cipherKey,
        encryptedCandidate,
        this.keys.publicTopicId
      );
      if (envelope.senderPeerId === this.localPeerId) return;
      if (parsed.peer_id) {
        this.peerTrackerIdMap.set(envelope.senderPeerId, parsed.peer_id);
      }
      if (envelope.targetPeerId && envelope.targetPeerId !== this.localPeerId) return;
      this.callbacks.onEnvelope({
        ...envelope,
        transport: 'tracker-wss',
      });
    } catch {
      // Ignore undecryptable tracker messages
    }
  }

  private scheduleReconnect(conn: TrackerConnection): void {
    if (!this.active || conn.reconnectTimer !== null) return;
    const delayMs = Math.min(30_000, 2_000 * 2 ** conn.reconnectAttempt);
    conn.reconnectAttempt = Math.min(conn.reconnectAttempt + 1, 5);
    conn.reconnectTimer = setTimeout(() => {
      conn.reconnectTimer = null;
      if (this.active && this.connections.has(conn.url)) {
        this.openTracker(conn);
      }
    }, delayMs);
  }

  private emitHealth(): void {
    this.callbacks.onHealthChange?.(this.getRelayHealth());
  }
}
