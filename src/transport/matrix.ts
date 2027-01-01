import {
  decryptPayload,
  encryptPayload,
  generateMessageId,
  isEncryptedPayload,
} from './crypto';
import type {
  DerivedRoomKeys,
  EncryptedPayload,
  MatrixBridgeConfig,
  RelayHealth,
  TransportEnvelope,
} from './types';

interface MatrixRegisterResponse {
  readonly access_token?: string;
  readonly user_id?: string;
}

interface MatrixDirectoryResponse {
  readonly room_id?: string;
}

interface MatrixJoinResponse {
  readonly room_id?: string;
}

interface MatrixTimelineEvent {
  readonly event_id?: string;
  readonly sender?: string;
  readonly origin_server_ts?: number;
  readonly type?: string;
  readonly content?: {
    readonly msgtype?: string;
    readonly body?: string;
    readonly 'io.kadr.e2ee'?: EncryptedPayload;
  };
}

interface MatrixSyncResponse {
  readonly next_batch?: string;
  readonly rooms?: {
    readonly join?: Record<
      string,
      {
        readonly timeline?: {
          readonly events?: readonly MatrixTimelineEvent[];
        };
      }
    >;
  };
}

export interface MatrixTransportCallbacks {
  readonly onEnvelope: (envelope: TransportEnvelope) => void;
  readonly onHealthChange?: (health: RelayHealth) => void;
}

export interface MatrixConnectOptions {
  readonly config: MatrixBridgeConfig;
  readonly keys: DerivedRoomKeys;
  readonly localPeerId: string;
  /** Wrap outbound messages in AES-256-GCM room cipher (default true) */
  readonly enableE2ee?: boolean;
}

function normalizeHomeserverUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

/**
 * Matrix Client-Server API v3 adapter supporting guest registration or user access token,
 * `/sync` long-polling, and optional AES-256-GCM E2EE envelope wrapping.
 */
export class MatrixBridgeTransport {
  private readonly callbacks: MatrixTransportCallbacks;
  private abortController: AbortController | null = null;
  private homeserverUrl = '';
  private accessToken = '';
  private userId = '';
  private resolvedRoomId = '';
  private nextBatch = '';
  private keys: DerivedRoomKeys | null = null;
  private localPeerId = '';
  private enableE2ee = true;
  private running = false;
  private readonly seenEventIds = new Set<string>();
  private health: RelayHealth = {
    transportId: 'matrix-optional',
    url: '',
    status: 'disabled',
    rttMs: null,
    lastEventAtMs: null,
  };

  constructor(callbacks: MatrixTransportCallbacks) {
    this.callbacks = callbacks;
  }

  public getHealth(): RelayHealth {
    return this.health;
  }

  public isConnected(): boolean {
    return this.running && this.health.status === 'connected';
  }

  public async connect(options: MatrixConnectOptions): Promise<void> {
    this.disconnect();

    if (!options.config.enabled) {
      this.updateHealth({ url: '', status: 'disabled', rttMs: null, error: undefined });
      return;
    }

    const baseUrl = normalizeHomeserverUrl(options.config.homeserverUrl);
    const roomTarget = options.config.roomIdOrAlias.trim();
    if (!baseUrl || !roomTarget) {
      this.updateHealth({
        url: baseUrl,
        status: 'disconnected',
        error: 'Matrix homeserver URL and room ID/alias are required',
      });
      return;
    }

    this.homeserverUrl = baseUrl;
    this.keys = options.keys;
    this.localPeerId = options.localPeerId;
    this.enableE2ee = options.enableE2ee ?? true;
    this.running = true;
    this.abortController = new AbortController();

    this.updateHealth({ url: baseUrl, status: 'connecting', error: undefined });

    try {
      // 1. Acquire access token (user-supplied or guest registration)
      if (options.config.accessToken?.trim()) {
        this.accessToken = options.config.accessToken.trim();
        this.userId = options.config.userId?.trim() ?? '';
      } else {
        const guest = await this.registerGuest(this.abortController.signal);
        this.accessToken = guest.accessToken;
        this.userId = guest.userId;
      }

      // 2. Resolve room alias (#room:server) if needed, then join room
      let roomId = roomTarget;
      if (roomTarget.startsWith('#')) {
        roomId = await this.resolveRoomAlias(roomTarget, this.abortController.signal);
      }
      this.resolvedRoomId = await this.joinRoom(roomId, this.abortController.signal);

      // 3. Perform initial sync to establish `next_batch` token and measure real RTT
      const syncStart = performance.now();
      const initial = await this.fetchSync(undefined, 0, this.abortController.signal);
      const rttMs = Math.max(1, Math.round(performance.now() - syncStart));
      if (initial.next_batch) {
        this.nextBatch = initial.next_batch;
      }

      this.updateHealth({
        status: 'connected',
        rttMs,
        lastEventAtMs: Date.now(),
        error: undefined,
      });

      await this.processSyncResponse(initial);

      // 4. Begin non-blocking long-poll loop
      void this.syncLoop();
    } catch (err) {
      if (!this.running) return;
      this.updateHealth({
        status: 'disconnected',
        error: err instanceof Error ? err.message : 'Matrix connection failed',
      });
    }
  }

  public async sendEnvelope(envelope: TransportEnvelope): Promise<boolean> {
    if (
      !this.running ||
      !this.accessToken ||
      !this.resolvedRoomId ||
      !this.keys ||
      !this.abortController
    ) {
      return false;
    }

    const txnId = `kadr-${generateMessageId()}`;
    const url = `${this.homeserverUrl}/_matrix/client/v3/rooms/${encodeURIComponent(
      this.resolvedRoomId
    )}/send/m.room.message/${encodeURIComponent(txnId)}`;

    let bodyObj: Record<string, unknown>;
    if (this.enableE2ee) {
      const encrypted = await encryptPayload(
        this.keys.cipherKey,
        envelope,
        this.keys.publicTopicId
      );
      bodyObj = {
        msgtype: 'm.text',
        body: '[kadr-e2ee]',
        'io.kadr.e2ee': encrypted,
      };
    } else {
      const chatText =
        envelope.kind === 'chat-message' &&
        typeof envelope.payload === 'object' &&
        envelope.payload !== null &&
        'text' in envelope.payload
          ? String((envelope.payload as { text: unknown }).text)
          : JSON.stringify(envelope);
      bodyObj = {
        msgtype: 'm.text',
        body: chatText,
      };
    }

    const startedAt = performance.now();
    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(bodyObj),
        signal: this.abortController.signal,
      });

      if (!response.ok) {
        this.updateHealth({
          status: 'degraded',
          error: `Matrix send failed (${response.status})`,
        });
        return false;
      }

      const rttMs = Math.max(1, Math.round(performance.now() - startedAt));
      this.updateHealth({
        status: 'connected',
        rttMs,
        lastEventAtMs: Date.now(),
        error: undefined,
      });
      return true;
    } catch {
      return false;
    }
  }

  public disconnect(): void {
    this.running = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.accessToken = '';
    this.userId = '';
    this.resolvedRoomId = '';
    this.nextBatch = '';
    this.keys = null;
    this.seenEventIds.clear();
    this.updateHealth({ status: 'disabled', rttMs: null, error: undefined });
  }

  private async registerGuest(
    signal: AbortSignal
  ): Promise<{ readonly accessToken: string; readonly userId: string }> {
    const res = await fetch(
      `${this.homeserverUrl}/_matrix/client/v3/register?kind=guest`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal,
      }
    );
    if (!res.ok) {
      throw new Error(`Matrix guest registration rejected (${res.status})`);
    }
    const data = (await res.json()) as MatrixRegisterResponse;
    if (!data.access_token) {
      throw new Error('Matrix guest registration did not return an access_token');
    }
    return {
      accessToken: data.access_token,
      userId: data.user_id ?? '',
    };
  }

  private async resolveRoomAlias(alias: string, signal: AbortSignal): Promise<string> {
    const res = await fetch(
      `${this.homeserverUrl}/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
      {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal,
      }
    );
    if (!res.ok) {
      throw new Error(`Failed to resolve Matrix room alias (${res.status})`);
    }
    const data = (await res.json()) as MatrixDirectoryResponse;
    if (!data.room_id) {
      throw new Error('Matrix room directory returned no room_id');
    }
    return data.room_id;
  }

  private async joinRoom(roomIdOrAlias: string, signal: AbortSignal): Promise<string> {
    const res = await fetch(
      `${this.homeserverUrl}/_matrix/client/v3/join/${encodeURIComponent(roomIdOrAlias)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
        signal,
      }
    );
    if (!res.ok) {
      throw new Error(`Matrix room join failed (${res.status})`);
    }
    const data = (await res.json()) as MatrixJoinResponse;
    return data.room_id ?? roomIdOrAlias;
  }

  private async fetchSync(
    since: string | undefined,
    timeoutMs: number,
    signal: AbortSignal
  ): Promise<MatrixSyncResponse> {
    const params = new URLSearchParams({
      timeout: String(timeoutMs),
    });
    if (since) {
      params.set('since', since);
    }
    const filter = JSON.stringify({
      room: {
        rooms: [this.resolvedRoomId],
        timeline: { limit: 30 },
        ephemeral: { types: [] },
        account_data: { types: [] },
      },
      presence: { types: [] },
    });
    params.set('filter', filter);

    const res = await fetch(
      `${this.homeserverUrl}/_matrix/client/v3/sync?${params.toString()}`,
      {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal,
      }
    );
    if (!res.ok) {
      throw new Error(`Matrix /sync failed (${res.status})`);
    }
    return (await res.json()) as MatrixSyncResponse;
  }

  private async syncLoop(): Promise<void> {
    let backoffMs = 1_500;
    while (this.running && this.abortController) {
      try {
        const syncRes = await this.fetchSync(
          this.nextBatch || undefined,
          25_000,
          this.abortController.signal
        );
        if (!this.running) break;
        backoffMs = 1_500;
        if (syncRes.next_batch) {
          this.nextBatch = syncRes.next_batch;
        }
        this.updateHealth({
          status: 'connected',
          lastEventAtMs: Date.now(),
          error: undefined,
        });
        await this.processSyncResponse(syncRes);
      } catch (err) {
        if (!this.running || this.abortController?.signal.aborted) break;
        this.updateHealth({
          status: 'degraded',
          error: err instanceof Error ? err.message : 'Matrix /sync error',
        });
        await this.delay(backoffMs);
        backoffMs = Math.min(20_000, backoffMs * 2);
      }
    }
  }

  private async processSyncResponse(syncRes: MatrixSyncResponse): Promise<void> {
    if (!this.keys || !this.resolvedRoomId) return;
    const joinedRoom = syncRes.rooms?.join?.[this.resolvedRoomId];
    const events = joinedRoom?.timeline?.events;
    if (!events || events.length === 0) return;

    for (const ev of events) {
      if (ev.type !== 'm.room.message' || !ev.content) continue;
      if (ev.event_id) {
        if (this.seenEventIds.has(ev.event_id)) continue;
        this.seenEventIds.add(ev.event_id);
      }
      if (this.userId && ev.sender === this.userId) continue;

      const e2eeBlock = ev.content['io.kadr.e2ee'];
      if (e2eeBlock && isEncryptedPayload(e2eeBlock)) {
        try {
          const envelope = await decryptPayload<TransportEnvelope>(
            this.keys.cipherKey,
            e2eeBlock,
            this.keys.publicTopicId
          );
          if (envelope.senderPeerId === this.localPeerId) continue;
          if (envelope.targetPeerId && envelope.targetPeerId !== this.localPeerId) continue;
          this.callbacks.onEnvelope({
            ...envelope,
            transport: 'matrix-optional',
          });
        } catch {
          // Ignore events encrypted with a different room key
        }
        continue;
      }

      if (!this.enableE2ee && typeof ev.content.body === 'string' && ev.content.body.trim()) {
        const sender = ev.sender ?? 'matrix-user';
        const envelope: TransportEnvelope = {
          id: ev.event_id ?? generateMessageId(),
          kind: 'chat-message',
          roomId: this.keys.roomId,
          senderPeerId: `matrix:${sender}`,
          lamport: 0,
          sentAtMs: ev.origin_server_ts ?? Date.now(),
          reliability: 'reliable-ordered',
          transport: 'matrix-optional',
          payload: {
            id: ev.event_id ?? generateMessageId(),
            senderPeerId: `matrix:${sender}`,
            senderName: sender.replace(/^@/, '').split(':')[0] ?? sender,
            senderHue: 210,
            senderRole: 'viewer',
            text: ev.content.body,
            sentAtMs: ev.origin_server_ts ?? Date.now(),
            transport: 'matrix-optional',
          },
        };
        this.callbacks.onEnvelope(envelope);
      }
    }
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.abortController?.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
  }

  private updateHealth(patch: Partial<RelayHealth>): void {
    this.health = { ...this.health, ...patch };
    this.callbacks.onHealthChange?.(this.health);
  }
}
