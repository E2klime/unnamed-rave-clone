import type {
  ParsedMediaRef,
  ProviderPlaybackState,
  SubtitleTrackData,
} from '../providers/types';
import type {
  StreamChatMessage,
  TransportHealthSummary,
} from '../transport/types';

export interface LamportClock {
  readonly counter: number;
  readonly peerId: string;
}

export type ParticipantRole = 'host' | 'co-host' | 'viewer';

export type GovernancePreset = 'cinema' | 'dj-queue' | 'open-party';

export interface GovernanceRules {
  readonly preset: GovernancePreset;
  readonly viewersCanControlPlayback: boolean;
  readonly viewersCanAddToQueue: boolean;
  readonly viewersCanVoteSkip: boolean;
  readonly voteSkipThresholdPct: number;
  readonly waitOnBufferingPeers: boolean;
  readonly bufferingWaitThresholdMs: number;
  readonly roomLocked: boolean;
  readonly knockToJoinEnabled: boolean;
  readonly slowModeSeconds: number;
  readonly reactionCooldownMs: number;
  readonly alignLiveDelayToSlowest: boolean;
}

export type DriftStrictness = 'strict' | 'balanced' | 'relaxed';

export type PllTier = 'deadzone' | 'pll-nudge' | 'hard-seek';

export interface CristianProbePayload {
  readonly probeId: string;
  /** Peer send timestamp in ms */
  readonly t1: number;
}

export interface CristianReplyPayload {
  readonly probeId: string;
  /** Original peer send timestamp in ms */
  readonly t1: number;
  /** Host receive timestamp in ms */
  readonly t2: number;
  /** Host reply send timestamp in ms */
  readonly t3: number;
}

export interface ClockSyncEstimate {
  /** hostTimeMs - localTimeMs */
  readonly offsetMs: number;
  /** Median-filtered round-trip time in ms */
  readonly rttMs: number;
  /** Jitter spread across sliding sample window in ms */
  readonly jitterMs: number;
  readonly sampleCount: number;
  readonly lastUpdatedAtMs: number;
}

export interface PlaybackReference {
  readonly media: ParsedMediaRef | null;
  readonly status: 'idle' | 'playing' | 'paused' | 'buffering-wait';
  readonly positionSeconds: number;
  readonly referenceHostTimeMs: number;
  readonly playbackRate: number;
  readonly revision: number;
  readonly updatedByPeerId: string;
  readonly waitingForPeerIds: readonly string[];
  readonly targetLiveLatencySeconds?: number;
}

export interface QueueItem {
  readonly id: string;
  readonly media: ParsedMediaRef;
  readonly addedByPeerId: string;
  readonly addedByName: string;
  readonly addedAtMs: number;
  readonly voteSkipPeerIds: readonly string[];
}

export interface WatchHistoryEntry {
  readonly id: string;
  readonly media: ParsedMediaRef;
  readonly playedAtMs: number;
  readonly addedByName: string;
}

export interface RoomChatMessage {
  readonly id: string;
  readonly senderPeerId: string;
  readonly senderName: string;
  readonly senderHue: number;
  readonly senderRole: ParticipantRole;
  readonly text: string;
  readonly sentAtMs: number;
  readonly transport: 'webrtc-dc' | 'nostr-e2ee' | 'matrix-optional' | 'local';
  readonly isSystem?: boolean;
}

export type ReactionKind = 'applause' | 'laugh' | 'shock' | 'fire' | 'heart';

export interface ReactionEvent {
  readonly id: string;
  readonly senderPeerId: string;
  readonly senderName: string;
  readonly kind: ReactionKind;
  readonly sentAtMs: number;
}

export interface CountdownState {
  readonly active: boolean;
  readonly label: string;
  readonly startsAtHostTimeMs: number;
  readonly durationSeconds: number;
  readonly initiatedByPeerId: string;
}

export interface ParticipantState {
  readonly peerId: string;
  readonly publicKeyHex: string;
  readonly displayName: string;
  readonly username?: string;
  readonly avatarUrl?: string;
  readonly avatarHue: number;
  readonly telegramUserId?: number;
  readonly isVerifiedTelegram: boolean;
  readonly role: ParticipantRole;
  readonly joinedAtMs: number;
  readonly lastSeenAtMs: number;
  readonly isConnected: boolean;
  readonly isBuffering: boolean;
  readonly driftMs: number | null;
  readonly liveLatencySeconds?: number;
  readonly isSpeaking: boolean;
  readonly isVoiceMuted: boolean;
  readonly isInVoice: boolean;
}

export interface ModerationBanEntry {
  readonly peerId: string;
  readonly telegramUserId?: number;
  readonly displayName: string;
  readonly bannedByPeerId: string;
  readonly bannedAtMs: number;
  readonly reason?: string;
}

export interface PendingKnockEntry {
  readonly peerId: string;
  readonly displayName: string;
  readonly avatarHue: number;
  readonly telegramUserId?: number;
  readonly requestedAtMs: number;
}

export interface ReplicatedRoomSnapshot {
  readonly roomId: string;
  readonly lamport: LamportClock;
  readonly hostPeerId: string;
  readonly hostEpoch: number;
  readonly createdAtMs: number;
  readonly playback: PlaybackReference;
  readonly governance: GovernanceRules;
  readonly queue: readonly QueueItem[];
  readonly history: readonly WatchHistoryEntry[];
  readonly participants: readonly ParticipantState[];
  readonly bans: readonly ModerationBanEntry[];
  readonly pendingKnocks: readonly PendingKnockEntry[];
  readonly sharedSubtitles: readonly SubtitleTrackData[];
  readonly activeSubtitleId: string | null;
  readonly countdown: CountdownState | null;
  readonly recentChat: readonly RoomChatMessage[];
}

export type RoomActionPayload =
  | { readonly type: 'play'; readonly positionSeconds?: number }
  | { readonly type: 'pause'; readonly positionSeconds: number }
  | { readonly type: 'seek'; readonly positionSeconds: number }
  | { readonly type: 'setRate'; readonly playbackRate: number }
  | { readonly type: 'loadMedia'; readonly media: ParsedMediaRef; readonly autoplay?: boolean }
  | { readonly type: 'queueAdd'; readonly media: ParsedMediaRef; readonly playNext?: boolean }
  | { readonly type: 'queueRemove'; readonly itemId: string }
  | { readonly type: 'queueReorder'; readonly fromIndex: number; readonly toIndex: number }
  | { readonly type: 'queueAdvance'; readonly itemId?: string }
  | { readonly type: 'voteSkip'; readonly itemId: string }
  | { readonly type: 'setGovernance'; readonly patch: Partial<GovernanceRules> }
  | { readonly type: 'setParticipantRole'; readonly targetPeerId: string; readonly role: ParticipantRole }
  | { readonly type: 'kickPeer'; readonly targetPeerId: string }
  | { readonly type: 'banPeer'; readonly targetPeerId: string; readonly reason?: string }
  | { readonly type: 'unbanPeer'; readonly targetPeerId: string }
  | { readonly type: 'approveKnock'; readonly targetPeerId: string; readonly approved: boolean }
  | { readonly type: 'reportBuffering'; readonly isBuffering: boolean; readonly liveLatencySeconds?: number }
  | { readonly type: 'skipBufferingWait' }
  | { readonly type: 'shareSubtitle'; readonly track: SubtitleTrackData }
  | { readonly type: 'selectSubtitle'; readonly subtitleId: string | null }
  | { readonly type: 'startCountdown'; readonly label: string; readonly durationSeconds: number }
  | { readonly type: 'cancelCountdown' }
  | { readonly type: 'claimHost'; readonly newEpoch: number };

export interface SignedRoomAction {
  readonly actionId: string;
  readonly actorPeerId: string;
  readonly actorName: string;
  readonly lamport: number;
  readonly timestampMs: number;
  readonly action: RoomActionPayload;
  readonly signatureHex?: string;
}

export interface AttributionNotice {
  readonly id: string;
  readonly actorPeerId: string;
  readonly actorName: string;
  readonly actionType:
    | 'play'
    | 'pause'
    | 'seek'
    | 'rate'
    | 'media'
    | 'skip'
    | 'host-failover'
    | 'buffering-wait';
  readonly positionSeconds?: number;
  readonly playbackRate?: number;
  readonly mediaTitle?: string;
  readonly timestampMs: number;
  readonly canQuickResume?: boolean;
  readonly canSkipWait?: boolean;
}

export interface LocalSyncDiagnostics {
  readonly driftMs: number;
  readonly targetPositionSeconds: number;
  readonly localPositionSeconds: number;
  readonly activePllTier: PllTier;
  readonly appliedPlaybackRate: number;
  readonly audioOffsetMs: number;
  readonly strictness: DriftStrictness;
  readonly clockEstimate: ClockSyncEstimate;
  readonly lastHardSeekAtMs: number | null;
  readonly hardSeekCooldownMs: number;
  readonly isLockedInSync: boolean;
  readonly liveAlignmentDelaySeconds: number | null;
}

export interface RoomSessionViewModel {
  readonly connectionStatus:
    | 'idle'
    | 'connecting'
    | 'knocking'
    | 'connected'
    | 'reconnecting'
    | 'kicked'
    | 'banned'
    | 'error';
  readonly roomId: string | null;
  readonly roomSecret: string | null;
  readonly localPeerId: string;
  readonly localRole: ParticipantRole;
  readonly isHost: boolean;
  readonly snapshot: ReplicatedRoomSnapshot | null;
  readonly diagnostics: LocalSyncDiagnostics;
  readonly transportHealth: TransportHealthSummary;
  readonly recentAttributions: readonly AttributionNotice[];
  readonly recentReactions: readonly ReactionEvent[];
  readonly streamChat: readonly StreamChatMessage[];
  readonly errorMessage?: string;
}

export interface BindableMediaPlayer {
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(seconds: number): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  getState(): ProviderPlaybackState;
}

export interface CreateRoomOptions {
  readonly initialMedia?: ParsedMediaRef;
  readonly governancePreset?: GovernancePreset;
  readonly roomId?: string;
  readonly roomSecret?: string;
}

export interface RoomSessionController {
  createRoom(options?: CreateRoomOptions): Promise<{ readonly roomId: string; readonly roomSecret: string }>;
  joinRoom(roomId: string, roomSecret: string): Promise<void>;
  leaveRoom(): Promise<void>;
  dispatchAction(action: RoomActionPayload): Promise<void>;
  sendChatMessage(text: string): Promise<void>;
  sendReaction(kind: ReactionKind): Promise<void>;
  snapToHost(): Promise<void>;
  setAudioOffsetMs(offsetMs: number): void;
  setDriftStrictness(strictness: DriftStrictness): void;
  reportLocalPlaybackState(state: ProviderPlaybackState): void;
  reportLocalVoiceState(isInVoice: boolean, isSpeaking: boolean, isMuted: boolean): void;
  bindMediaPlayer(player: BindableMediaPlayer | null): void;
  getViewModel(): RoomSessionViewModel;
  subscribe(cb: (vm: RoomSessionViewModel) => void): () => void;
  destroy(): void;
}
