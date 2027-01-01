import type {
  ClientSignalMessage,
  ServerSignalMessage,
  SignalingServerConfig,
} from './types';
import { verifyTelegramInitData } from './telegram-auth';

export interface SignalSocketLike {
  readonly id?: string;
  readonly readyState: number;
  send(data: string): void;
  close?(code?: number, reason?: string): void;
}

const WS_OPEN_STATE = 1;
const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;
const TOPIC_ID_PATTERN = /^[0-9a-fA-F]{16,128}$/;
const PEER_ID_PATTERN = /^[A-Za-z0-9_-]{3,128}$/;

interface ConnectedPeerRecord {
  readonly socket: SignalSocketLike;
  readonly peerId: string;
  readonly roomId: string;
  readonly topicId: string;
  readonly telegramVerified: boolean;
  readonly telegramUserId?: number;
  joinedAtMs: number;
  lastActivityAtMs: number;
}

interface TopicRoom {
  readonly roomId: string;
  readonly topicId: string;
  readonly peers: Map<string, ConnectedPeerRecord>;
}

export interface SignalingCoreStats {
  readonly roomCount: number;
  readonly peerCount: number;
  readonly verifiedPeerCount: number;
  readonly memoryRssBytes: number;
}

export interface SignalingCoreHandlers {
  handleMessage(socket: SignalSocketLike, rawPayload: string | Buffer | Uint8Array): void;
  handleDisconnect(socket: SignalSocketLike): void;
  pruneIdlePeers(maxIdleMs?: number, nowMs?: number): number;
  getRoomPeers(roomId: string): readonly string[];
  getStats(): SignalingCoreStats;
  clear(): void;
}

function safeSend(socket: SignalSocketLike, message: ServerSignalMessage): void {
  if (socket.readyState !== WS_OPEN_STATE) return;
  try {
    socket.send(JSON.stringify(message));
  } catch {
    // Ignore transient closed-socket write errors; disconnect cleanup handles removal.
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseClientMessage(raw: string): ClientSignalMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObjectRecord(parsed) || typeof parsed.type !== 'string') {
    return null;
  }

  switch (parsed.type) {
    case 'ping':
      if (typeof parsed.ts === 'number' && Number.isFinite(parsed.ts)) {
        return { type: 'ping', ts: parsed.ts };
      }
      return null;

    case 'join':
      if (
        typeof parsed.roomId === 'string' &&
        typeof parsed.topicId === 'string' &&
        typeof parsed.peerId === 'string' &&
        (parsed.initDataRaw === undefined || typeof parsed.initDataRaw === 'string')
      ) {
        return {
          type: 'join',
          roomId: parsed.roomId,
          topicId: parsed.topicId,
          peerId: parsed.peerId,
          initDataRaw: parsed.initDataRaw,
        };
      }
      return null;

    case 'leave':
      if (typeof parsed.roomId === 'string' && typeof parsed.peerId === 'string') {
        return {
          type: 'leave',
          roomId: parsed.roomId,
          peerId: parsed.peerId,
        };
      }
      return null;

    case 'signal':
      if (
        typeof parsed.roomId === 'string' &&
        typeof parsed.fromPeerId === 'string' &&
        typeof parsed.toPeerId === 'string'
      ) {
        return {
          type: 'signal',
          roomId: parsed.roomId,
          fromPeerId: parsed.fromPeerId,
          toPeerId: parsed.toPeerId,
          data: parsed.data,
        };
      }
      return null;

    case 'broadcast':
      if (typeof parsed.roomId === 'string' && typeof parsed.fromPeerId === 'string') {
        return {
          type: 'broadcast',
          roomId: parsed.roomId,
          fromPeerId: parsed.fromPeerId,
          data: parsed.data,
        };
      }
      return null;

    default:
      return null;
  }
}

/**
 * Stateless (<30 MB RAM, zero DB) WebSocket room & topic signaling router.
 * Operates exclusively on opaque topic IDs and end-to-end encrypted payloads.
 */
export function createSignalingCore(
  config: Pick<
    SignalingServerConfig,
    'maxPeersPerRoom' | 'maxPayloadBytes' | 'telegramBotToken'
  >
): SignalingCoreHandlers {
  const rooms = new Map<string, TopicRoom>();
  const socketIndex = new Map<SignalSocketLike, ConnectedPeerRecord>();

  const removePeer = (record: ConnectedPeerRecord): void => {
    socketIndex.delete(record.socket);
    const room = rooms.get(record.roomId);
    if (!room) return;

    const current = room.peers.get(record.peerId);
    if (current && current.socket === record.socket) {
      room.peers.delete(record.peerId);
      for (const other of room.peers.values()) {
        safeSend(other.socket, {
          type: 'peer-left',
          roomId: record.roomId,
          peerId: record.peerId,
        });
      }
    }

    if (room.peers.size === 0) {
      rooms.delete(record.roomId);
    }
  };

  const handleDisconnect = (socket: SignalSocketLike): void => {
    const existing = socketIndex.get(socket);
    if (existing) {
      removePeer(existing);
    }
  };

  const handleMessage = (
    socket: SignalSocketLike,
    rawPayload: string | Buffer | Uint8Array
  ): void => {
    const rawText =
      typeof rawPayload === 'string'
        ? rawPayload
        : Buffer.isBuffer(rawPayload)
          ? rawPayload.toString('utf8')
          : Buffer.from(rawPayload).toString('utf8');

    if (Buffer.byteLength(rawText, 'utf8') > config.maxPayloadBytes) {
      safeSend(socket, {
        type: 'error',
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Signaling message exceeds maximum permitted payload size',
      });
      return;
    }

    const message = parseClientMessage(rawText);
    if (!message) {
      safeSend(socket, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Malformed or unrecognized signaling message',
      });
      return;
    }

    const nowMs = Date.now();
    const existingRecord = socketIndex.get(socket);
    if (existingRecord) {
      existingRecord.lastActivityAtMs = nowMs;
    }

    if (message.type === 'ping') {
      safeSend(socket, {
        type: 'pong',
        ts: message.ts,
        serverTs: nowMs,
      });
      return;
    }

    if (message.type === 'leave') {
      if (existingRecord) {
        removePeer(existingRecord);
      }
      return;
    }

    if (message.type === 'join') {
      if (
        !ROOM_ID_PATTERN.test(message.roomId) ||
        !TOPIC_ID_PATTERN.test(message.topicId) ||
        !PEER_ID_PATTERN.test(message.peerId)
      ) {
        safeSend(socket, {
          type: 'error',
          code: 'INVALID_IDENTIFIERS',
          message: 'Invalid roomId, topicId, or peerId format',
        });
        return;
      }

      if (existingRecord) {
        removePeer(existingRecord);
      }

      let room = rooms.get(message.roomId);
      if (room && room.topicId !== message.topicId) {
        safeSend(socket, {
          type: 'error',
          code: 'TOPIC_MISMATCH',
          message: 'Room topic hash does not match active room session',
        });
        return;
      }

      if (!room) {
        room = {
          roomId: message.roomId,
          topicId: message.topicId,
          peers: new Map<string, ConnectedPeerRecord>(),
        };
        rooms.set(message.roomId, room);
      }

      if (room.peers.size >= config.maxPeersPerRoom && !room.peers.has(message.peerId)) {
        safeSend(socket, {
          type: 'error',
          code: 'ROOM_FULL',
          message: 'Room peer capacity reached',
        });
        return;
      }

      // If the same peerId reconnects from a fresh socket, replace the stale socket cleanly
      const superseded = room.peers.get(message.peerId);
      if (superseded && superseded.socket !== socket) {
        socketIndex.delete(superseded.socket);
        room.peers.delete(message.peerId);
      }

      let telegramVerified = false;
      let telegramUserId: number | undefined;
      if (message.initDataRaw && config.telegramBotToken) {
        const verification = verifyTelegramInitData(
          message.initDataRaw,
          config.telegramBotToken
        );
        if (verification.valid) {
          telegramVerified = true;
          telegramUserId = verification.userId;
        }
      }

      const existingPeerIds = Array.from(room.peers.keys());
      const peerRecord: ConnectedPeerRecord = {
        socket,
        peerId: message.peerId,
        roomId: message.roomId,
        topicId: message.topicId,
        telegramVerified,
        telegramUserId,
        joinedAtMs: nowMs,
        lastActivityAtMs: nowMs,
      };

      room.peers.set(message.peerId, peerRecord);
      socketIndex.set(socket, peerRecord);

      safeSend(socket, {
        type: 'joined',
        roomId: message.roomId,
        peerId: message.peerId,
        peers: existingPeerIds,
        telegramVerified,
        telegramUserId,
      });

      for (const other of room.peers.values()) {
        if (other.peerId !== message.peerId) {
          safeSend(other.socket, {
            type: 'peer-joined',
            roomId: message.roomId,
            peerId: message.peerId,
            telegramVerified,
          });
        }
      }
      return;
    }

    if (!existingRecord || existingRecord.roomId !== message.roomId) {
      safeSend(socket, {
        type: 'error',
        code: 'NOT_JOINED',
        message: 'Socket must join room before sending signals',
      });
      return;
    }

    const room = rooms.get(existingRecord.roomId);
    if (!room) {
      safeSend(socket, {
        type: 'error',
        code: 'ROOM_NOT_FOUND',
        message: 'Room no longer active',
      });
      return;
    }

    if (message.type === 'signal') {
      const target = room.peers.get(message.toPeerId);
      if (target) {
        safeSend(target.socket, {
          type: 'signal',
          roomId: existingRecord.roomId,
          fromPeerId: existingRecord.peerId,
          data: message.data,
        });
      }
      return;
    }

    if (message.type === 'broadcast') {
      for (const other of room.peers.values()) {
        if (other.peerId !== existingRecord.peerId) {
          safeSend(other.socket, {
            type: 'broadcast',
            roomId: existingRecord.roomId,
            fromPeerId: existingRecord.peerId,
            data: message.data,
          });
        }
      }
    }
  };

  const pruneIdlePeers = (maxIdleMs = 90_000, nowMs = Date.now()): number => {
    let pruned = 0;
    for (const record of Array.from(socketIndex.values())) {
      if (nowMs - record.lastActivityAtMs > maxIdleMs) {
        removePeer(record);
        record.socket.close?.(4000, 'Idle timeout');
        pruned += 1;
      }
    }
    return pruned;
  };

  const getRoomPeers = (roomId: string): readonly string[] => {
    const room = rooms.get(roomId);
    return room ? Array.from(room.peers.keys()) : [];
  };

  const getStats = (): SignalingCoreStats => {
    let verifiedPeerCount = 0;
    for (const record of socketIndex.values()) {
      if (record.telegramVerified) verifiedPeerCount += 1;
    }
    return {
      roomCount: rooms.size,
      peerCount: socketIndex.size,
      verifiedPeerCount,
      memoryRssBytes:
        typeof process !== 'undefined' && typeof process.memoryUsage === 'function'
          ? process.memoryUsage().rss
          : 0,
    };
  };

  const clear = (): void => {
    rooms.clear();
    socketIndex.clear();
  };

  return {
    handleMessage,
    handleDisconnect,
    pruneIdlePeers,
    getRoomPeers,
    getStats,
    clear,
  };
}
