export type ClientSignalMessage =
  | {
      readonly type: 'join';
      readonly roomId: string;
      readonly topicId: string;
      readonly peerId: string;
      readonly initDataRaw?: string;
    }
  | {
      readonly type: 'leave';
      readonly roomId: string;
      readonly peerId: string;
    }
  | {
      readonly type: 'signal';
      readonly roomId: string;
      readonly fromPeerId: string;
      readonly toPeerId: string;
      readonly data: unknown;
    }
  | {
      readonly type: 'broadcast';
      readonly roomId: string;
      readonly fromPeerId: string;
      readonly data: unknown;
    }
  | {
      readonly type: 'ping';
      readonly ts: number;
    };

export type ServerSignalMessage =
  | {
      readonly type: 'joined';
      readonly roomId: string;
      readonly peerId: string;
      readonly peers: readonly string[];
      readonly telegramVerified: boolean;
      readonly telegramUserId?: number;
    }
  | {
      readonly type: 'peer-joined';
      readonly roomId: string;
      readonly peerId: string;
      readonly telegramVerified: boolean;
    }
  | {
      readonly type: 'peer-left';
      readonly roomId: string;
      readonly peerId: string;
    }
  | {
      readonly type: 'signal';
      readonly roomId: string;
      readonly fromPeerId: string;
      readonly data: unknown;
    }
  | {
      readonly type: 'broadcast';
      readonly roomId: string;
      readonly fromPeerId: string;
      readonly data: unknown;
    }
  | {
      readonly type: 'pong';
      readonly ts: number;
      readonly serverTs: number;
    }
  | {
      readonly type: 'error';
      readonly code: string;
      readonly message: string;
    };

export interface TelegramInitDataVerificationResult {
  readonly valid: boolean;
  readonly userId?: number;
  readonly username?: string;
  readonly firstName?: string;
  readonly authDate?: number;
  readonly reason?: string;
}

export interface SignalingServerConfig {
  readonly port: number;
  readonly host: string;
  readonly wsPath: string;
  readonly telegramBotToken?: string;
  readonly maxPeersPerRoom: number;
  readonly maxPayloadBytes: number;
  readonly heartbeatIntervalMs: number;
}
