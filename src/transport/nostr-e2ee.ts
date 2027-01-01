import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import {
  bytesToHex,
  decryptPayload,
  encryptPayload,
  generateMessageId,
  isEncryptedPayload,
  utf8ToBytes,
} from './crypto';
import type { DerivedRoomKeys, RelayHealth, TransportEnvelope } from './types';

/** NIP-01 ephemeral event kind (20000-29999) for signaling & live telemetry */
export const NOSTR_KIND_EPHEMERAL = 24242;
/** NIP-01 regular stored event kind (1000-9999) for E2EE chat & snapshot scrollback */
export const NOSTR_KIND_PERSISTENT = 4242;

export interface NostrEvent {
  readonly id: string;
  readonly pubkey: string;
  readonly created_at: number;
  readonly kind: number;
  readonly tags: readonly (readonly string[])[];
  readonly content: string;
  readonly sig: string;
}

export interface NostrKeypair {
  readonly secretKey: Uint8Array;
  readonly publicKeyHex: string;
}

export function generateNostrKeypair(): NostrKeypair {
  const { secretKey, publicKey } = schnorr.keygen();
  return {
    secretKey,
    publicKeyHex: bytesToHex(publicKey),
  };
}

export function serializeNostrEventForId(
  event: Pick<NostrEvent, 'pubkey' | 'created_at' | 'kind' | 'tags' | 'content'>
): string {
  return JSON.stringify([
    0,
    event.pubkey,
    event.created_at,
    event.kind,
    event.tags,
    event.content,
  ]);
}

export function computeNostrEventId(
  event: Pick<NostrEvent, 'pubkey' | 'created_at' | 'kind' | 'tags' | 'content'>
): string {
  const serialized = serializeNostrEventForId(event);
  return bytesToHex(sha256(utf8ToBytes(serialized)));
}

export function createSignedNostrEvent(
  keypair: NostrKeypair,
  params: {
    readonly kind: number;
    readonly tags: readonly (readonly string[])[];
    readonly content: string;
    readonly createdAtSec?: number;
  }
): NostrEvent {
  const created_at = params.createdAtSec ?? Math.floor(Date.now() / 1000);
  const unsigned = {
    pubkey: keypair.publicKeyHex,
    created_at,
    kind: params.kind,
    tags: params.tags,
    content: params.content,
  };
  const id = computeNostrEventId(unsigned);
  const sig = bytesToHex(schnorr.sign(id, keypair.secretKey));
  return {
    id,
    ...unsigned,
    sig,
  };
}

export function verifyNostrEvent(event: NostrEvent): boolean {
  if (
    typeof event.id !== 'string' ||
    typeof event.pubkey !== 'string' ||
    typeof event.sig !== 'string' ||
    typeof event.content !== 'string' ||
    typeof event.kind !== 'number' ||
    typeof event.created_at !== 'number' ||
    !Array.isArray(event.tags)
  ) {
    return false;
  }
  const expectedId = computeNostrEventId(event);
  if (expectedId !== event.id) return false;
  try {
    return schnorr.verify(event.sig, event.id, event.pubkey);
  } catch {
    return false;
  }
}

interface RelayConnection {
  readonly url: string;
  ws: WebSocket | null;
  subId: string;
  benchSentAtMs: number | null;
  eoseReceived: boolean;
  isSelectedActive: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  health: RelayHealth;
}

export interface NostrE2eeCallbacks {
  readonly onEnvelope: (envelope: TransportEnvelope) => void;
  readonly onHealthChange?: (relays: readonly RelayHealth[]) => void;
}

export interface NostrE2eeConnectOptions {
  readonly relays: readonly string[];
  readonly keys: DerivedRoomKeys;
  readonly localPeerId: string;
  readonly maxActiveRelays?: number;
  readonly scrollbackWindowSeconds?: number;
}

const MAX_SEEN_EVENT_IDS = 4096;

function isPersistentKind(kind: TransportEnvelope['kind']): boolean {
  return (
    kind === 'chat-message' ||
    kind === 'room-snapshot' ||
    kind === 'subtitle-share'
  );
}

/**
 * Pure WebSocket NIP-01 Nostr transport with:
 *  - BIP-340 Schnorr event signing & verification (@noble/curves/secp256k1)
 *  - AES-256-GCM encrypted `content` tagged `#t = publicTopicId`
 *  - Automatic REQ -> EOSE RTT benchmarking selecting the fastest 2-3 relays
 */
export class NostrE2eeTransport {
  private readonly keypair: NostrKeypair;
  private readonly callbacks: NostrE2eeCallbacks;
  private readonly connections = new Map<string, RelayConnection>();
  private readonly seenEventIds = new Set<string>();
  private readonly seenEventOrder: string[] = [];
  private keys: DerivedRoomKeys | null = null;
  private localPeerId = '';
  private maxActiveRelays = 3;
  private scrollbackWindowSeconds = 3600;
  private active = false;

  constructor(callbacks: NostrE2eeCallbacks) {
    this.callbacks = callbacks;
    this.keypair = generateNostrKeypair();
  }

  public getPublicKeyHex(): string {
    return this.keypair.publicKeyHex;
  }

  public getRelayHealth(): readonly RelayHealth[] {
    return Array.from(this.connections.values()).map((conn) => conn.health);
  }

  public hasConnectedRelay(): boolean {
    for (const conn of this.connections.values()) {
      if (conn.ws?.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  public connect(options: NostrE2eeConnectOptions): void {
    this.disconnect();
    this.keys = options.keys;
    this.localPeerId = options.localPeerId;
    this.maxActiveRelays = Math.max(1, Math.min(options.maxActiveRelays ?? 3, 5));
    this.scrollbackWindowSeconds = options.scrollbackWindowSeconds ?? 3600;
    this.active = true;

    const uniqueRelays = Array.from(
      new Set(
        options.relays
          .map((u) => u.trim())
          .filter((u) => u.startsWith('wss://') || u.startsWith('ws://'))
      )
    );

    if (typeof globalThis.WebSocket !== 'function') {
      for (const url of uniqueRelays) {
        this.connections.set(url, {
          url,
          ws: null,
          subId: '',
          benchSentAtMs: null,
          eoseReceived: false,
          isSelectedActive: false,
          reconnectAttempt: 0,
          reconnectTimer: null,
          health: {
            transportId: 'nostr-e2ee',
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

    for (const url of uniqueRelays) {
      const conn: RelayConnection = {
        url,
        ws: null,
        subId: `kadr-${generateMessageId().slice(0, 10)}`,
        benchSentAtMs: null,
        eoseReceived: false,
        isSelectedActive: true,
        reconnectAttempt: 0,
        reconnectTimer: null,
        health: {
          transportId: 'nostr-e2ee',
          url,
          status: 'connecting',
          rttMs: null,
          lastEventAtMs: null,
        },
      };
      this.connections.set(url, conn);
      this.openRelay(conn);
    }
    this.emitHealth();
  }

  public async publishEnvelope(envelope: TransportEnvelope): Promise<number> {
    if (!this.active || !this.keys) return 0;

    const encrypted = await encryptPayload(
      this.keys.cipherKey,
      envelope,
      this.keys.publicTopicId
    );
    const kind = isPersistentKind(envelope.kind)
      ? NOSTR_KIND_PERSISTENT
      : NOSTR_KIND_EPHEMERAL;

    const tags: string[][] = [['t', this.keys.publicTopicId]];
    if (kind === NOSTR_KIND_EPHEMERAL) {
      tags.push(['expiration', String(Math.floor(Date.now() / 1000) + 120)]);
    }

    const event = createSignedNostrEvent(this.keypair, {
      kind,
      tags,
      content: JSON.stringify(encrypted),
    });

    this.markSeen(event.id);
    const frame = JSON.stringify(['EVENT', event]);

    const targets = this.getPublishingRelays();
    let sentCount = 0;
    for (const conn of targets) {
      if (conn.ws && conn.ws.readyState === WebSocket.OPEN) {
        try {
          conn.ws.send(frame);
          sentCount += 1;
        } catch {
          // Ignore send failures on closing sockets
        }
      }
    }
    return sentCount;
  }

  public disconnect(): void {
    this.active = false;
    for (const conn of this.connections.values()) {
      if (conn.reconnectTimer !== null) {
        clearTimeout(conn.reconnectTimer);
        conn.reconnectTimer = null;
      }
      if (conn.ws) {
        if (conn.ws.readyState === WebSocket.OPEN && conn.subId) {
          try {
            conn.ws.send(JSON.stringify(['CLOSE', conn.subId]));
          } catch {
            // Ignore close send errors
          }
        }
        conn.ws.onopen = null;
        conn.ws.onmessage = null;
        conn.ws.onerror = null;
        conn.ws.onclose = null;
        try {
          conn.ws.close();
        } catch {
          // Ignore close errors
        }
        conn.ws = null;
      }
    }
    this.connections.clear();
    this.seenEventIds.clear();
    this.seenEventOrder.length = 0;
    this.keys = null;
    this.emitHealth();
  }

  private openRelay(conn: RelayConnection): void {
    if (!this.active || !this.keys) return;
    const topicId = this.keys.publicTopicId;
    conn.health = { ...conn.health, status: 'connecting', error: undefined };
    this.emitHealth();

    let ws: WebSocket;
    try {
      ws = new WebSocket(conn.url);
    } catch (err) {
      conn.health = {
        ...conn.health,
        status: 'disconnected',
        error: err instanceof Error ? err.message : 'Failed to connect relay',
      };
      this.emitHealth();
      this.scheduleReconnect(conn);
      return;
    }

    conn.ws = ws;

    ws.onopen = () => {
      if (conn.ws !== ws || !this.active) return;
      conn.reconnectAttempt = 0;
      conn.eoseReceived = false;
      conn.subId = `kadr-${generateMessageId().slice(0, 10)}`;
      conn.benchSentAtMs = performance.now();

      const sinceSec = Math.floor(Date.now() / 1000) - this.scrollbackWindowSeconds;
      const reqFrame = JSON.stringify([
        'REQ',
        conn.subId,
        {
          kinds: [NOSTR_KIND_PERSISTENT, NOSTR_KIND_EPHEMERAL],
          '#t': [topicId],
          since: sinceSec,
          limit: 60,
        },
      ]);
      ws.send(reqFrame);

      conn.health = {
        ...conn.health,
        status: 'connected',
        lastEventAtMs: Date.now(),
        error: undefined,
      };
      this.rebalanceActiveRelays();
      this.emitHealth();
    };

    ws.onmessage = (event: MessageEvent<unknown>) => {
      if (conn.ws !== ws || !this.active) return;
      const raw = typeof event.data === 'string' ? event.data : String(event.data ?? '');
      void this.handleRelayMessage(conn, raw);
    };

    ws.onerror = () => {
      if (conn.ws !== ws) return;
      conn.health = {
        ...conn.health,
        status: 'degraded',
        error: 'Relay socket error',
      };
      this.emitHealth();
    };

    ws.onclose = () => {
      if (conn.ws !== ws) return;
      conn.ws = null;
      conn.eoseReceived = false;
      if (this.active) {
        conn.health = { ...conn.health, status: 'disconnected' };
        this.rebalanceActiveRelays();
        this.emitHealth();
        this.scheduleReconnect(conn);
      }
    };
  }

  private async handleRelayMessage(conn: RelayConnection, raw: string): Promise<void> {
    if (!this.keys) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!Array.isArray(parsed) || parsed.length < 2) return;

    const msgType = parsed[0];
    const nowMs = Date.now();

    if (msgType === 'EOSE') {
      const subId = parsed[1];
      if (subId === conn.subId) {
        conn.eoseReceived = true;
        const measuredRtt =
          conn.benchSentAtMs !== null
            ? Math.max(1, Math.round(performance.now() - conn.benchSentAtMs))
            : conn.health.rttMs;
        conn.benchSentAtMs = null;
        conn.health = {
          ...conn.health,
          status: 'connected',
          rttMs: measuredRtt,
          lastEventAtMs: nowMs,
          error: undefined,
        };
        this.rebalanceActiveRelays();
        this.emitHealth();
      }
      return;
    }

    if (msgType === 'NOTICE') {
      const noticeText = typeof parsed[1] === 'string' ? parsed[1] : 'Relay notice';
      conn.health = {
        ...conn.health,
        lastEventAtMs: nowMs,
        error: noticeText,
      };
      this.emitHealth();
      return;
    }

    if (msgType === 'OK') {
      conn.health = { ...conn.health, lastEventAtMs: nowMs };
      return;
    }

    if (msgType === 'EVENT' && parsed.length >= 3) {
      const candidate = parsed[2] as NostrEvent;
      if (!candidate || typeof candidate !== 'object' || typeof candidate.id !== 'string') {
        return;
      }
      if (this.seenEventIds.has(candidate.id)) return;
      this.markSeen(candidate.id);

      conn.health = { ...conn.health, lastEventAtMs: nowMs };

      if (!verifyNostrEvent(candidate)) return;

      let encryptedCandidate: unknown;
      try {
        encryptedCandidate = JSON.parse(candidate.content);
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
        if (envelope.targetPeerId && envelope.targetPeerId !== this.localPeerId) return;
        this.callbacks.onEnvelope({
          ...envelope,
          transport: 'nostr-e2ee',
        });
      } catch {
        // Ignore events encrypted with a different room secret
      }
    }
  }

  private rebalanceActiveRelays(): void {
    const openRelays = Array.from(this.connections.values()).filter(
      (c) => c.ws?.readyState === WebSocket.OPEN
    );
    openRelays.sort((a, b) => {
      const rttA = a.health.rttMs ?? Number.POSITIVE_INFINITY;
      const rttB = b.health.rttMs ?? Number.POSITIVE_INFINITY;
      return rttA - rttB;
    });

    const selected = new Set(openRelays.slice(0, this.maxActiveRelays));
    for (const conn of this.connections.values()) {
      conn.isSelectedActive = selected.has(conn);
    }
  }

  private getPublishingRelays(): RelayConnection[] {
    const selected = Array.from(this.connections.values()).filter(
      (c) => c.isSelectedActive && c.ws?.readyState === WebSocket.OPEN
    );
    if (selected.length > 0) return selected;
    return Array.from(this.connections.values())
      .filter((c) => c.ws?.readyState === WebSocket.OPEN)
      .slice(0, this.maxActiveRelays);
  }

  private markSeen(eventId: string): void {
    if (this.seenEventIds.has(eventId)) return;
    this.seenEventIds.add(eventId);
    this.seenEventOrder.push(eventId);
    if (this.seenEventOrder.length > MAX_SEEN_EVENT_IDS) {
      const oldest = this.seenEventOrder.shift();
      if (oldest) this.seenEventIds.delete(oldest);
    }
  }

  private scheduleReconnect(conn: RelayConnection): void {
    if (!this.active || conn.reconnectTimer !== null) return;
    const delayMs = Math.min(30_000, 1_500 * 2 ** conn.reconnectAttempt);
    conn.reconnectAttempt = Math.min(conn.reconnectAttempt + 1, 5);
    conn.reconnectTimer = setTimeout(() => {
      conn.reconnectTimer = null;
      if (this.active && this.connections.has(conn.url)) {
        this.openRelay(conn);
      }
    }, delayMs);
  }

  private emitHealth(): void {
    this.callbacks.onHealthChange?.(this.getRelayHealth());
  }
}
