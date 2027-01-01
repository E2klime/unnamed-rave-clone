import { ed25519 } from '@noble/curves/ed25519';
import {
  generateMessageId,
  hexToBytes,
  utf8ToBytes,
} from '../transport/crypto';
import type { ParsedMediaRef } from '../providers/types';
import { computeSlowestLiveLatencySeconds } from './pll';
import type {
  AttributionNotice,
  GovernancePreset,
  GovernanceRules,
  LamportClock,
  ParticipantRole,
  ParticipantState,
  PendingKnockEntry,
  PlaybackReference,
  QueueItem,
  ReplicatedRoomSnapshot,
  RoomActionPayload,
  RoomChatMessage,
  SignedRoomAction,
  WatchHistoryEntry,
} from './types';

const MAX_RECENT_CHAT = 150;
const MAX_WATCH_HISTORY = 100;
const MAX_WAIT_BUFFERING_PEERS = 6;
const ED25519_PUBKEY_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;
const ED25519_SIG_HEX_PATTERN = /^[0-9a-fA-F]{128}$/;

export function createDefaultGovernance(
  preset: GovernancePreset = 'cinema'
): GovernanceRules {
  switch (preset) {
    case 'dj-queue':
      return {
        preset: 'dj-queue',
        viewersCanControlPlayback: false,
        viewersCanAddToQueue: true,
        viewersCanVoteSkip: true,
        voteSkipThresholdPct: 50,
        waitOnBufferingPeers: true,
        bufferingWaitThresholdMs: 2_000,
        roomLocked: false,
        knockToJoinEnabled: false,
        slowModeSeconds: 0,
        reactionCooldownMs: 1_200,
        alignLiveDelayToSlowest: true,
      };
    case 'open-party':
      return {
        preset: 'open-party',
        viewersCanControlPlayback: true,
        viewersCanAddToQueue: true,
        viewersCanVoteSkip: true,
        voteSkipThresholdPct: 50,
        waitOnBufferingPeers: true,
        bufferingWaitThresholdMs: 2_000,
        roomLocked: false,
        knockToJoinEnabled: false,
        slowModeSeconds: 0,
        reactionCooldownMs: 1_200,
        alignLiveDelayToSlowest: true,
      };
    case 'cinema':
    default:
      return {
        preset: 'cinema',
        viewersCanControlPlayback: false,
        viewersCanAddToQueue: false,
        viewersCanVoteSkip: false,
        voteSkipThresholdPct: 50,
        waitOnBufferingPeers: true,
        bufferingWaitThresholdMs: 2_000,
        roomLocked: false,
        knockToJoinEnabled: false,
        slowModeSeconds: 0,
        reactionCooldownMs: 1_200,
        alignLiveDelayToSlowest: true,
      };
  }
}

export function createInitialSnapshot(params: {
  readonly roomId: string;
  readonly host: ParticipantState;
  readonly governancePreset?: GovernancePreset;
  readonly initialMedia?: ParsedMediaRef | null;
  readonly nowMs?: number;
}): ReplicatedRoomSnapshot {
  const nowMs = params.nowMs ?? Date.now();
  const hostParticipant: ParticipantState = {
    ...params.host,
    role: 'host',
    joinedAtMs: params.host.joinedAtMs || nowMs,
    lastSeenAtMs: nowMs,
    isConnected: true,
  };

  const initialMedia = params.initialMedia ?? null;
  const playback: PlaybackReference = {
    media: initialMedia,
    status: initialMedia ? 'paused' : 'idle',
    positionSeconds: initialMedia?.startSeconds ?? 0,
    referenceHostTimeMs: nowMs,
    playbackRate: 1,
    revision: 1,
    updatedByPeerId: hostParticipant.peerId,
    waitingForPeerIds: [],
  };

  return {
    roomId: params.roomId,
    lamport: { counter: 1, peerId: hostParticipant.peerId },
    hostPeerId: hostParticipant.peerId,
    hostEpoch: 1,
    createdAtMs: nowMs,
    playback,
    governance: createDefaultGovernance(params.governancePreset ?? 'cinema'),
    queue: [],
    history: [],
    participants: [hostParticipant],
    bans: [],
    pendingKnocks: [],
    sharedSubtitles: [],
    activeSubtitleId: null,
    countdown: null,
    recentChat: [],
  };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`)
    .join(',')}}`;
}

/**
 * Deterministic canonical bytes used for Ed25519 signing and verification of room actions.
 */
export function canonicalActionBytes(
  action: Omit<SignedRoomAction, 'signatureHex'>
): Uint8Array<ArrayBuffer> {
  const payload = stableStringify({
    actionId: action.actionId,
    actorPeerId: action.actorPeerId,
    actorName: action.actorName,
    lamport: action.lamport,
    timestampMs: action.timestampMs,
    action: action.action,
  });
  return utf8ToBytes(`kadr:action:v1:${payload}`);
}

/**
 * Verifies an Ed25519 signature over a `SignedRoomAction` using `@noble/curves/ed25519`.
 */
export function verifySignedAction(
  signedAction: SignedRoomAction,
  publicKeyHex: string
): boolean {
  if (
    !signedAction.signatureHex ||
    !ED25519_SIG_HEX_PATTERN.test(signedAction.signatureHex) ||
    !ED25519_PUBKEY_HEX_PATTERN.test(publicKeyHex)
  ) {
    return false;
  }

  try {
    const { signatureHex, ...unsigned } = signedAction;
    const messageBytes = canonicalActionBytes(unsigned);
    const sigBytes = hexToBytes(signatureHex);
    const pubKeyBytes = hexToBytes(publicKeyHex);
    return ed25519.verify(sigBytes, messageBytes, pubKeyBytes);
  } catch {
    return false;
  }
}

export function compareLamport(a: LamportClock, b: LamportClock): number {
  if (a.counter !== b.counter) {
    return a.counter - b.counter;
  }
  if (a.peerId === b.peerId) return 0;
  return a.peerId < b.peerId ? -1 : 1;
}

export function isPeerBanned(
  snapshot: ReplicatedRoomSnapshot,
  peerId: string,
  telegramUserId?: number
): boolean {
  return snapshot.bans.some(
    (ban) =>
      ban.peerId === peerId ||
      (telegramUserId !== undefined && ban.telegramUserId === telegramUserId)
  );
}

export function getParticipantRole(
  snapshot: ReplicatedRoomSnapshot,
  peerId: string
): ParticipantRole | null {
  if (snapshot.hostPeerId === peerId) return 'host';
  const participant = snapshot.participants.find((p) => p.peerId === peerId);
  return participant ? participant.role : null;
}

export function canPerformAction(
  snapshot: ReplicatedRoomSnapshot,
  actorPeerId: string,
  action: RoomActionPayload
): { readonly allowed: boolean; readonly reason?: string } {
  const actor = snapshot.participants.find((p) => p.peerId === actorPeerId);
  if (isPeerBanned(snapshot, actorPeerId, actor?.telegramUserId)) {
    return { allowed: false, reason: 'Actor is banned from this room' };
  }

  const role = getParticipantRole(snapshot, actorPeerId);
  const isHost = role === 'host';
  const isStaff = role === 'host' || role === 'co-host';
  const rules = snapshot.governance;

  switch (action.type) {
    case 'claimHost':
      if (!actor || !actor.isConnected) {
        return { allowed: false, reason: 'Only connected room participants can claim host' };
      }
      if (actorPeerId === snapshot.hostPeerId) {
        return { allowed: false, reason: 'Active Room Host cannot claim host' };
      }
      if (action.newEpoch !== snapshot.hostEpoch + 1) {
        return { allowed: false, reason: 'Invalid host epoch transition' };
      }
      return { allowed: true };

    case 'reportBuffering':
      return actor
        ? { allowed: true }
        : { allowed: false, reason: 'Unknown participant' };

    case 'play':
    case 'pause':
    case 'seek':
    case 'setRate':
    case 'loadMedia':
    case 'skipBufferingWait':
    case 'startCountdown':
    case 'cancelCountdown':
      if (isStaff || rules.viewersCanControlPlayback) {
        return { allowed: true };
      }
      return { allowed: false, reason: 'Playback control restricted by room governance' };

    case 'queueAdd':
      if (isStaff || rules.viewersCanAddToQueue) {
        return { allowed: true };
      }
      return { allowed: false, reason: 'Queue additions restricted by room governance' };

    case 'voteSkip':
      if (!actor) return { allowed: false, reason: 'Unknown participant' };
      if (isStaff || rules.viewersCanVoteSkip) {
        return { allowed: true };
      }
      return { allowed: false, reason: 'Vote-to-skip disabled by room governance' };

    case 'queueRemove':
    case 'queueReorder':
    case 'queueAdvance':
    case 'shareSubtitle':
    case 'selectSubtitle':
      if (isStaff || rules.viewersCanControlPlayback) {
        return { allowed: true };
      }
      return { allowed: false, reason: 'Queue/subtitle mutation requires Host or Co-Host' };

    case 'setParticipantRole':
      if (!isHost) {
        return { allowed: false, reason: 'Only the Room Host can assign roles' };
      }
      return { allowed: true };

    case 'setGovernance':
    case 'kickPeer':
    case 'banPeer':
    case 'unbanPeer':
    case 'approveKnock':
      if (!isStaff) {
        return { allowed: false, reason: 'Moderation requires Host or Co-Host' };
      }
      if (
        (action.type === 'kickPeer' || action.type === 'banPeer') &&
        action.targetPeerId === snapshot.hostPeerId
      ) {
        return { allowed: false, reason: 'Cannot moderate the active Room Host' };
      }
      return { allowed: true };
  }
}

interface PlaybackReferenceWithVotes extends PlaybackReference {
  readonly currentVoteSkipPeerIds?: readonly string[];
}

/**
 * Returns the peer IDs that have voted to skip the currently playing track,
 * stored separately from `queue[0].voteSkipPeerIds` so current-track votes
 * never collide with queue-item skip votes.
 */
export function getCurrentTrackVoteSkipPeerIds(
  snapshot: ReplicatedRoomSnapshot
): readonly string[] {
  const playback = snapshot.playback as PlaybackReferenceWithVotes;
  return Array.isArray(playback.currentVoteSkipPeerIds)
    ? playback.currentVoteSkipPeerIds
    : [];
}

function projectPlaybackNow(playback: PlaybackReference, nowMs: number): number {
  if (playback.status !== 'playing') {
    return Math.max(0, playback.positionSeconds);
  }
  const elapsedSec = Math.max(0, (nowMs - playback.referenceHostTimeMs) / 1000);
  return Math.max(0, playback.positionSeconds + elapsedSec * playback.playbackRate);
}

function appendHistory(
  history: readonly WatchHistoryEntry[],
  media: ParsedMediaRef | null,
  addedByName: string,
  playedAtMs: number
): readonly WatchHistoryEntry[] {
  if (!media) return history;
  const entry: WatchHistoryEntry = {
    id: generateMessageId(),
    media,
    playedAtMs,
    addedByName,
  };
  return [entry, ...history].slice(0, MAX_WATCH_HISTORY);
}

export interface ApplyRoomActionResult {
  readonly snapshot: ReplicatedRoomSnapshot;
  readonly applied: boolean;
  readonly attribution?: AttributionNotice;
  readonly reason?: string;
}

/**
 * Pure deterministic Lamport-clocked room reducer handling all playback, queue,
 * governance, buffering-wait, countdown, subtitle, moderation, and failover actions.
 */
export function applyRoomAction(
  snapshot: ReplicatedRoomSnapshot,
  signedAction: SignedRoomAction,
  nowMs = Date.now()
): ApplyRoomActionResult {
  const permission = canPerformAction(
    snapshot,
    signedAction.actorPeerId,
    signedAction.action
  );
  if (!permission.allowed) {
    return {
      snapshot,
      applied: false,
      reason: permission.reason,
    };
  }

  const nextLamport: LamportClock = {
    counter: Math.max(snapshot.lamport.counter, signedAction.lamport) + 1,
    peerId: signedAction.actorPeerId,
  };

  const { action } = signedAction;
  const basePlayback = snapshot.playback;
  let attribution: AttributionNotice | undefined;

  switch (action.type) {
    case 'play': {
      const nextPos =
        typeof action.positionSeconds === 'number' && Number.isFinite(action.positionSeconds)
          ? Math.max(0, action.positionSeconds)
          : projectPlaybackNow(basePlayback, nowMs);
      const nextPlayback: PlaybackReference = {
        ...basePlayback,
        status: basePlayback.media ? 'playing' : 'idle',
        positionSeconds: nextPos,
        referenceHostTimeMs: nowMs,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
        waitingForPeerIds: [],
      };
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'play',
        positionSeconds: nextPos,
        timestampMs: nowMs,
      };
      return {
        snapshot: { ...snapshot, lamport: nextLamport, playback: nextPlayback },
        applied: true,
        attribution,
      };
    }

    case 'pause': {
      const nextPos = Math.max(0, action.positionSeconds);
      const nextPlayback: PlaybackReference = {
        ...basePlayback,
        status: basePlayback.media ? 'paused' : 'idle',
        positionSeconds: nextPos,
        referenceHostTimeMs: nowMs,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
        waitingForPeerIds: [],
      };
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'pause',
        positionSeconds: nextPos,
        timestampMs: nowMs,
        canQuickResume: true,
      };
      return {
        snapshot: { ...snapshot, lamport: nextLamport, playback: nextPlayback },
        applied: true,
        attribution,
      };
    }

    case 'seek': {
      const nextPos = Math.max(0, action.positionSeconds);
      const nextPlayback: PlaybackReference = {
        ...basePlayback,
        positionSeconds: nextPos,
        referenceHostTimeMs: nowMs,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
      };
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'seek',
        positionSeconds: nextPos,
        timestampMs: nowMs,
      };
      return {
        snapshot: { ...snapshot, lamport: nextLamport, playback: nextPlayback },
        applied: true,
        attribution,
      };
    }

    case 'setRate': {
      const clampedRate = Math.max(0.25, Math.min(2.0, action.playbackRate));
      const currentPos = projectPlaybackNow(basePlayback, nowMs);
      const nextPlayback: PlaybackReference = {
        ...basePlayback,
        positionSeconds: currentPos,
        referenceHostTimeMs: nowMs,
        playbackRate: clampedRate,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
      };
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'rate',
        playbackRate: clampedRate,
        timestampMs: nowMs,
      };
      return {
        snapshot: { ...snapshot, lamport: nextLamport, playback: nextPlayback },
        applied: true,
        attribution,
      };
    }

    case 'loadMedia': {
      const nextHistory = appendHistory(
        snapshot.history,
        basePlayback.media,
        signedAction.actorName,
        nowMs
      );
      const nextPlayback: PlaybackReference = {
        media: action.media,
        status: action.autoplay === false ? 'paused' : 'playing',
        positionSeconds: Math.max(0, action.media.startSeconds ?? 0),
        referenceHostTimeMs: nowMs,
        playbackRate: 1,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
        waitingForPeerIds: [],
      };
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'media',
        mediaTitle: action.media.title ?? action.media.canonicalUrl,
        timestampMs: nowMs,
      };
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          playback: nextPlayback,
          history: nextHistory,
        },
        applied: true,
        attribution,
      };
    }

    case 'queueAdd': {
      const newItem: QueueItem = {
        id: generateMessageId(),
        media: action.media,
        addedByPeerId: signedAction.actorPeerId,
        addedByName: signedAction.actorName,
        addedAtMs: nowMs,
        voteSkipPeerIds: [],
      };
      const nextQueue = action.playNext
        ? [newItem, ...snapshot.queue]
        : [...snapshot.queue, newItem];
      return {
        snapshot: { ...snapshot, lamport: nextLamport, queue: nextQueue },
        applied: true,
      };
    }

    case 'queueRemove': {
      const nextQueue = snapshot.queue.filter((item) => item.id !== action.itemId);
      if (nextQueue.length === snapshot.queue.length) {
        return { snapshot, applied: false, reason: 'Queue item not found' };
      }
      return {
        snapshot: { ...snapshot, lamport: nextLamport, queue: nextQueue },
        applied: true,
      };
    }

    case 'queueReorder': {
      const { fromIndex, toIndex } = action;
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= snapshot.queue.length ||
        toIndex >= snapshot.queue.length ||
        fromIndex === toIndex
      ) {
        return { snapshot, applied: false, reason: 'Invalid reorder indices' };
      }
      const nextQueue = [...snapshot.queue];
      const [moved] = nextQueue.splice(fromIndex, 1);
      if (!moved) return { snapshot, applied: false };
      nextQueue.splice(toIndex, 0, moved);
      return {
        snapshot: { ...snapshot, lamport: nextLamport, queue: nextQueue },
        applied: true,
      };
    }

    case 'queueAdvance': {
      const idx = action.itemId
        ? snapshot.queue.findIndex((item) => item.id === action.itemId)
        : 0;
      if (idx < 0 || idx >= snapshot.queue.length) {
        return { snapshot, applied: false, reason: 'Queue is empty' };
      }
      const chosen = snapshot.queue[idx]!;
      const nextQueue = [
        ...snapshot.queue.slice(0, idx),
        ...snapshot.queue.slice(idx + 1),
      ];
      const nextHistory = appendHistory(
        snapshot.history,
        basePlayback.media,
        chosen.addedByName,
        nowMs
      );
      const nextPlayback: PlaybackReference = {
        media: chosen.media,
        status: 'playing',
        positionSeconds: Math.max(0, chosen.media.startSeconds ?? 0),
        referenceHostTimeMs: nowMs,
        playbackRate: 1,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
        waitingForPeerIds: [],
      };
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'media',
        mediaTitle: chosen.media.title ?? chosen.media.canonicalUrl,
        timestampMs: nowMs,
      };
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          playback: nextPlayback,
          queue: nextQueue,
          history: nextHistory,
        },
        applied: true,
        attribution,
      };
    }

    case 'voteSkip': {
      const connectedCount = Math.max(
        1,
        snapshot.participants.filter((p) => p.isConnected).length
      );
      const thresholdPct = snapshot.governance.voteSkipThresholdPct;

      const explicitQueueIndex =
        action.itemId === 'current'
          ? -1
          : snapshot.queue.findIndex((item) => item.id === action.itemId);

      // Support voting to skip the currently playing track ('current' or active media sourceId)
      // independently from voting to remove a specific queued item (including queue[0].id).
      const isCurrentVote =
        action.itemId === 'current' ||
        (explicitQueueIndex === -1 &&
          basePlayback.media !== null &&
          action.itemId === basePlayback.media.sourceId);

      if (isCurrentVote) {
        if (!basePlayback.media) {
          return { snapshot, applied: false, reason: 'No active media to skip' };
        }

        const existingVoters = getCurrentTrackVoteSkipPeerIds(snapshot);
        const voters = existingVoters.includes(signedAction.actorPeerId)
          ? existingVoters
          : [...existingVoters, signedAction.actorPeerId];

        const votePct = (voters.length / connectedCount) * 100;
        const thresholdReached =
          thresholdPct >= 100 ? votePct >= 100 : votePct > thresholdPct;

        if (!thresholdReached) {
          const nextPlayback: PlaybackReferenceWithVotes = {
            ...basePlayback,
            currentVoteSkipPeerIds: voters,
          };
          return {
            snapshot: { ...snapshot, lamport: nextLamport, playback: nextPlayback },
            applied: true,
          };
        }

        // Threshold exceeded: archive current media and advance to next queue item (or stop if queue is empty)
        const nextHistory = appendHistory(
          snapshot.history,
          basePlayback.media,
          signedAction.actorName,
          nowMs
        );
        const nextQueueItem = snapshot.queue[0];
        if (nextQueueItem) {
          const remainingQueue = snapshot.queue.slice(1);
          const nextPlayback: PlaybackReference = {
            media: nextQueueItem.media,
            status: 'playing',
            positionSeconds: Math.max(0, nextQueueItem.media.startSeconds ?? 0),
            referenceHostTimeMs: nowMs,
            playbackRate: 1,
            revision: basePlayback.revision + 1,
            updatedByPeerId: signedAction.actorPeerId,
            waitingForPeerIds: [],
          };
          attribution = {
            id: signedAction.actionId,
            actorPeerId: signedAction.actorPeerId,
            actorName: signedAction.actorName,
            actionType: 'skip',
            mediaTitle: nextQueueItem.media.title ?? nextQueueItem.media.canonicalUrl,
            timestampMs: nowMs,
          };
          return {
            snapshot: {
              ...snapshot,
              lamport: nextLamport,
              playback: nextPlayback,
              queue: remainingQueue,
              history: nextHistory,
            },
            applied: true,
            attribution,
          };
        }

        const stoppedPlayback: PlaybackReference = {
          media: null,
          status: 'idle',
          positionSeconds: 0,
          referenceHostTimeMs: nowMs,
          playbackRate: 1,
          revision: basePlayback.revision + 1,
          updatedByPeerId: signedAction.actorPeerId,
          waitingForPeerIds: [],
        };
        attribution = {
          id: signedAction.actionId,
          actorPeerId: signedAction.actorPeerId,
          actorName: signedAction.actorName,
          actionType: 'skip',
          mediaTitle: basePlayback.media.title ?? basePlayback.media.canonicalUrl,
          timestampMs: nowMs,
        };
        return {
          snapshot: {
            ...snapshot,
            lamport: nextLamport,
            playback: stoppedPlayback,
            history: nextHistory,
          },
          applied: true,
          attribution,
        };
      }

      if (explicitQueueIndex < 0 || explicitQueueIndex >= snapshot.queue.length) {
        return { snapshot, applied: false, reason: 'No queue item available to skip' };
      }

      const targetItem = snapshot.queue[explicitQueueIndex]!;
      const voters = targetItem.voteSkipPeerIds.includes(signedAction.actorPeerId)
        ? targetItem.voteSkipPeerIds
        : [...targetItem.voteSkipPeerIds, signedAction.actorPeerId];

      const votePct = (voters.length / connectedCount) * 100;
      const thresholdReached =
        thresholdPct >= 100 ? votePct >= 100 : votePct > thresholdPct;

      if (!thresholdReached) {
        const updatedQueue = snapshot.queue.map((item, idx) =>
          idx === explicitQueueIndex ? { ...item, voteSkipPeerIds: voters } : item
        );
        return {
          snapshot: { ...snapshot, lamport: nextLamport, queue: updatedQueue },
          applied: true,
        };
      }

      const remainingQueue = [
        ...snapshot.queue.slice(0, explicitQueueIndex),
        ...snapshot.queue.slice(explicitQueueIndex + 1),
      ];
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'skip',
        mediaTitle: targetItem.media.title ?? targetItem.media.canonicalUrl,
        timestampMs: nowMs,
      };
      return {
        snapshot: { ...snapshot, lamport: nextLamport, queue: remainingQueue },
        applied: true,
        attribution,
      };
    }

    case 'setGovernance': {
      const presetBase =
        action.patch.preset && action.patch.preset !== snapshot.governance.preset
          ? createDefaultGovernance(action.patch.preset)
          : snapshot.governance;
      const nextGovernance: GovernanceRules = {
        ...presetBase,
        ...action.patch,
      };
      return {
        snapshot: { ...snapshot, lamport: nextLamport, governance: nextGovernance },
        applied: true,
      };
    }

    case 'setParticipantRole': {
      const exists = snapshot.participants.some((p) => p.peerId === action.targetPeerId);
      if (!exists) return { snapshot, applied: false, reason: 'Participant not found' };

      if (action.role === 'host') {
        const nextParticipants = snapshot.participants.map((p) => {
          if (p.peerId === action.targetPeerId) return { ...p, role: 'host' as const };
          if (p.peerId === snapshot.hostPeerId) return { ...p, role: 'co-host' as const };
          return p;
        });
        return {
          snapshot: {
            ...snapshot,
            lamport: nextLamport,
            hostPeerId: action.targetPeerId,
            hostEpoch: snapshot.hostEpoch + 1,
            participants: nextParticipants,
          },
          applied: true,
        };
      }

      const nextParticipants = snapshot.participants.map((p) =>
        p.peerId === action.targetPeerId ? { ...p, role: action.role } : p
      );
      return {
        snapshot: { ...snapshot, lamport: nextLamport, participants: nextParticipants },
        applied: true,
      };
    }

    case 'kickPeer': {
      const nextParticipants = snapshot.participants.filter(
        (p) => p.peerId !== action.targetPeerId
      );
      const nextWaiting = basePlayback.waitingForPeerIds.filter(
        (id) => id !== action.targetPeerId
      );
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          participants: nextParticipants,
          playback: { ...basePlayback, waitingForPeerIds: nextWaiting },
        },
        applied: true,
      };
    }

    case 'banPeer': {
      const target = snapshot.participants.find((p) => p.peerId === action.targetPeerId);
      const alreadyBanned = snapshot.bans.some((b) => b.peerId === action.targetPeerId);
      const nextBans = alreadyBanned
        ? snapshot.bans
        : [
            ...snapshot.bans,
            {
              peerId: action.targetPeerId,
              telegramUserId: target?.telegramUserId,
              displayName: target?.displayName ?? action.targetPeerId,
              bannedByPeerId: signedAction.actorPeerId,
              bannedAtMs: nowMs,
              reason: action.reason,
            },
          ];
      const nextParticipants = snapshot.participants.filter(
        (p) => p.peerId !== action.targetPeerId
      );
      const nextKnocks = snapshot.pendingKnocks.filter(
        (k) => k.peerId !== action.targetPeerId
      );
      const nextWaiting = basePlayback.waitingForPeerIds.filter(
        (id) => id !== action.targetPeerId
      );
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          participants: nextParticipants,
          bans: nextBans,
          pendingKnocks: nextKnocks,
          playback: { ...basePlayback, waitingForPeerIds: nextWaiting },
        },
        applied: true,
      };
    }

    case 'unbanPeer': {
      const nextBans = snapshot.bans.filter((b) => b.peerId !== action.targetPeerId);
      return {
        snapshot: { ...snapshot, lamport: nextLamport, bans: nextBans },
        applied: true,
      };
    }

    case 'approveKnock': {
      const nextKnocks = snapshot.pendingKnocks.filter(
        (k) => k.peerId !== action.targetPeerId
      );
      return {
        snapshot: { ...snapshot, lamport: nextLamport, pendingKnocks: nextKnocks },
        applied: true,
      };
    }

    case 'reportBuffering': {
      const nextParticipants = snapshot.participants.map((p) =>
        p.peerId === signedAction.actorPeerId
          ? {
              ...p,
              isBuffering: action.isBuffering,
              lastSeenAtMs: nowMs,
              ...(action.liveLatencySeconds !== undefined
                ? { liveLatencySeconds: action.liveLatencySeconds }
                : {}),
            }
          : p
      );

      let nextPlayback = basePlayback;
      if (snapshot.governance.alignLiveDelayToSlowest && basePlayback.media?.isLive) {
        const slowestLatency = computeSlowestLiveLatencySeconds(nextParticipants);
        if (slowestLatency !== null) {
          nextPlayback = {
            ...nextPlayback,
            targetLiveLatencySeconds: slowestLatency,
          };
        }
      }

      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          participants: nextParticipants,
          playback: nextPlayback,
        },
        applied: true,
      };
    }

    case 'skipBufferingWait': {
      const nextPlayback: PlaybackReference = {
        ...basePlayback,
        status: basePlayback.media ? 'playing' : 'idle',
        referenceHostTimeMs: nowMs,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
        waitingForPeerIds: [],
      };
      return {
        snapshot: { ...snapshot, lamport: nextLamport, playback: nextPlayback },
        applied: true,
      };
    }

    case 'shareSubtitle': {
      const exists = snapshot.sharedSubtitles.some((t) => t.id === action.track.id);
      const nextTracks = exists
        ? snapshot.sharedSubtitles.map((t) =>
            t.id === action.track.id ? action.track : t
          )
        : [...snapshot.sharedSubtitles, action.track];
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          sharedSubtitles: nextTracks,
          activeSubtitleId: snapshot.activeSubtitleId ?? action.track.id,
        },
        applied: true,
      };
    }

    case 'selectSubtitle': {
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          activeSubtitleId: action.subtitleId,
        },
        applied: true,
      };
    }

    case 'startCountdown': {
      const durationSeconds = Math.max(1, Math.min(60, Math.round(action.durationSeconds)));
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          countdown: {
            active: true,
            label: action.label.trim(),
            startsAtHostTimeMs: nowMs,
            durationSeconds,
            initiatedByPeerId: signedAction.actorPeerId,
          },
        },
        applied: true,
      };
    }

    case 'cancelCountdown': {
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          countdown: null,
        },
        applied: true,
      };
    }

    case 'claimHost': {
      const currentPos = projectPlaybackNow(basePlayback, nowMs);
      const nextParticipants = snapshot.participants.map((p) => {
        if (p.peerId === signedAction.actorPeerId) {
          return { ...p, role: 'host' as const, isConnected: true, lastSeenAtMs: nowMs };
        }
        if (p.peerId === snapshot.hostPeerId) {
          return { ...p, role: 'co-host' as const, isConnected: false };
        }
        return p;
      });
      const nextPlayback: PlaybackReference = {
        ...basePlayback,
        positionSeconds: currentPos,
        referenceHostTimeMs: nowMs,
        revision: basePlayback.revision + 1,
        updatedByPeerId: signedAction.actorPeerId,
      };
      attribution = {
        id: signedAction.actionId,
        actorPeerId: signedAction.actorPeerId,
        actorName: signedAction.actorName,
        actionType: 'host-failover',
        timestampMs: nowMs,
      };
      return {
        snapshot: {
          ...snapshot,
          lamport: nextLamport,
          hostPeerId: signedAction.actorPeerId,
          hostEpoch: action.newEpoch,
          participants: nextParticipants,
          playback: nextPlayback,
        },
        applied: true,
        attribution,
      };
    }
  }
}

/**
 * Evaluates small-group "Wait on Buffering Peers" (2..6 connected peers, stall > thresholdMs).
 * Transitions `playing` -> `buffering-wait` and auto-resumes when waiting peers recover.
 */
export function evaluateBufferingWait(
  snapshot: ReplicatedRoomSnapshot,
  bufferingSinceMs: ReadonlyMap<string, number>,
  nowMs = Date.now()
): { readonly snapshot: ReplicatedRoomSnapshot; readonly attribution?: AttributionNotice } {
  const rules = snapshot.governance;
  const playback = snapshot.playback;
  if (!rules.waitOnBufferingPeers || !playback.media) {
    return { snapshot };
  }

  const connected = snapshot.participants.filter((p) => p.isConnected);
  if (connected.length > MAX_WAIT_BUFFERING_PEERS) {
    if (playback.status === 'buffering-wait') {
      return {
        snapshot: {
          ...snapshot,
          playback: {
            ...playback,
            status: 'playing',
            referenceHostTimeMs: nowMs,
            revision: playback.revision + 1,
            waitingForPeerIds: [],
          },
        },
      };
    }
    return { snapshot };
  }

  const stalledPeers = connected.filter((p) => {
    if (!p.isBuffering) return false;
    const since = bufferingSinceMs.get(p.peerId);
    return since !== undefined && nowMs - since >= rules.bufferingWaitThresholdMs;
  });

  if (playback.status === 'playing' && stalledPeers.length > 0) {
    const currentPos = projectPlaybackNow(playback, nowMs);
    const firstStalled = stalledPeers[0]!;
    return {
      snapshot: {
        ...snapshot,
        lamport: { counter: snapshot.lamport.counter + 1, peerId: snapshot.hostPeerId },
        playback: {
          ...playback,
          status: 'buffering-wait',
          positionSeconds: currentPos,
          referenceHostTimeMs: nowMs,
          revision: playback.revision + 1,
          waitingForPeerIds: stalledPeers.map((p) => p.peerId),
        },
      },
      attribution: {
        id: generateMessageId(),
        actorPeerId: firstStalled.peerId,
        actorName: firstStalled.displayName,
        actionType: 'buffering-wait',
        positionSeconds: currentPos,
        timestampMs: nowMs,
        canSkipWait: true,
      },
    };
  }

  if (playback.status === 'buffering-wait') {
    const stillBufferingIds = connected
      .filter((p) => p.isBuffering)
      .map((p) => p.peerId);

    if (stillBufferingIds.length === 0) {
      return {
        snapshot: {
          ...snapshot,
          lamport: { counter: snapshot.lamport.counter + 1, peerId: snapshot.hostPeerId },
          playback: {
            ...playback,
            status: 'playing',
            referenceHostTimeMs: nowMs,
            revision: playback.revision + 1,
            waitingForPeerIds: [],
          },
        },
      };
    }

    const sameSet =
      stillBufferingIds.length === playback.waitingForPeerIds.length &&
      stillBufferingIds.every((id, idx) => playback.waitingForPeerIds[idx] === id);

    if (!sameSet) {
      return {
        snapshot: {
          ...snapshot,
          playback: {
            ...playback,
            waitingForPeerIds: stillBufferingIds,
          },
        },
      };
    }
  }

  return { snapshot };
}

export function upsertParticipant(
  snapshot: ReplicatedRoomSnapshot,
  incoming: ParticipantState,
  nowMs = Date.now()
): ReplicatedRoomSnapshot {
  if (isPeerBanned(snapshot, incoming.peerId, incoming.telegramUserId)) {
    return snapshot;
  }

  const existingIdx = snapshot.participants.findIndex((p) => p.peerId === incoming.peerId);
  let nextParticipants: ParticipantState[];

  if (existingIdx === -1) {
    // Never trust incoming role or joinedAtMs for newly joining peers
    const role: ParticipantRole =
      incoming.peerId === snapshot.hostPeerId ? 'host' : 'viewer';
    nextParticipants = [
      ...snapshot.participants,
      {
        ...incoming,
        role,
        joinedAtMs: nowMs,
        lastSeenAtMs: nowMs,
        isConnected: true,
      },
    ];
  } else {
    const prev = snapshot.participants[existingIdx]!;
    nextParticipants = snapshot.participants.map((p, idx) =>
      idx === existingIdx
        ? {
            ...prev,
            ...incoming,
            // Unconditionally preserve authoritative identity, public key, role, and original join timestamp
            peerId: prev.peerId,
            publicKeyHex: prev.publicKeyHex,
            role: prev.peerId === snapshot.hostPeerId ? 'host' : prev.role,
            joinedAtMs: prev.joinedAtMs,
            telegramUserId: prev.telegramUserId ?? incoming.telegramUserId,
            lastSeenAtMs: nowMs,
            isConnected: incoming.isConnected,
          }
        : p
    );
  }

  return {
    ...snapshot,
    participants: nextParticipants,
  };
}

export function markParticipantDisconnected(
  snapshot: ReplicatedRoomSnapshot,
  peerId: string,
  nowMs = Date.now()
): ReplicatedRoomSnapshot {
  let changed = false;
  const nextParticipants = snapshot.participants.map((p) => {
    if (p.peerId !== peerId) return p;
    if (!p.isConnected) return p;
    changed = true;
    return {
      ...p,
      isConnected: false,
      isBuffering: false,
      isSpeaking: false,
      lastSeenAtMs: nowMs,
    };
  });
  return changed ? { ...snapshot, participants: nextParticipants } : snapshot;
}

export function addPendingKnock(
  snapshot: ReplicatedRoomSnapshot,
  knock: PendingKnockEntry
): ReplicatedRoomSnapshot {
  if (snapshot.pendingKnocks.some((k) => k.peerId === knock.peerId)) {
    return snapshot;
  }
  return {
    ...snapshot,
    pendingKnocks: [...snapshot.pendingKnocks, knock],
  };
}

export function appendChatMessage(
  snapshot: ReplicatedRoomSnapshot,
  message: RoomChatMessage
): ReplicatedRoomSnapshot {
  if (snapshot.recentChat.some((m) => m.id === message.id)) {
    return snapshot;
  }
  const merged = [...snapshot.recentChat, message]
    .sort((a, b) => a.sentAtMs - b.sentAtMs)
    .slice(-MAX_RECENT_CHAT);
  return {
    ...snapshot,
    recentChat: merged,
  };
}

function splitBrainRolePriority(role: ParticipantRole | undefined): number {
  switch (role) {
    case 'host':
      return 0;
    case 'co-host':
      return 1;
    case 'viewer':
      return 2;
    default:
      return 3;
  }
}

/**
 * Deterministic, strictly antisymmetric equal-epoch split-brain host comparator
 * aligned with `rankHostCandidates`:
 *   1. Pre-claim role (Host/Co-Host before Viewer — observed in the peer snapshot)
 *   2. Earliest `joinedAtMs`
 *   3. Lexicographically smaller `peerId`
 *
 * Returns `< 0` if `local.hostPeerId` wins, `> 0` if `incoming.hostPeerId` wins.
 */
function compareSplitBrainHost(
  local: ReplicatedRoomSnapshot,
  incoming: ReplicatedRoomSnapshot
): number {
  const localHostInIncoming = incoming.participants.find(
    (p) => p.peerId === local.hostPeerId
  );
  const incomingHostInLocal = local.participants.find(
    (p) => p.peerId === incoming.hostPeerId
  );
  const localHostInSelf = local.participants.find(
    (p) => p.peerId === local.hostPeerId
  );
  const incomingHostInSelf = incoming.participants.find(
    (p) => p.peerId === incoming.hostPeerId
  );

  // Each snapshot retains the OTHER host's pre-claim role (before self-promotion to 'host')
  const localRolePriority = splitBrainRolePriority(localHostInIncoming?.role);
  const incomingRolePriority = splitBrainRolePriority(incomingHostInLocal?.role);
  if (localRolePriority !== incomingRolePriority) {
    return localRolePriority - incomingRolePriority;
  }

  const localJoinedAt = Math.min(
    localHostInSelf?.joinedAtMs ?? Number.MAX_SAFE_INTEGER,
    localHostInIncoming?.joinedAtMs ?? Number.MAX_SAFE_INTEGER
  );
  const incomingJoinedAt = Math.min(
    incomingHostInSelf?.joinedAtMs ?? Number.MAX_SAFE_INTEGER,
    incomingHostInLocal?.joinedAtMs ?? Number.MAX_SAFE_INTEGER
  );
  if (localJoinedAt !== incomingJoinedAt) {
    return localJoinedAt - incomingJoinedAt;
  }

  if (local.hostPeerId === incoming.hostPeerId) return 0;
  return local.hostPeerId < incoming.hostPeerId ? -1 : 1;
}

/**
 * Resolves replicated snapshots across peers using `(hostEpoch, splitBrainHost, lamport)` ordering
 * while merging recent chat buffers cleanly without losing messages.
 */
export function mergeSnapshots(
  local: ReplicatedRoomSnapshot | null,
  incoming: ReplicatedRoomSnapshot
): ReplicatedRoomSnapshot {
  if (!local) return incoming;

  let incomingWins: boolean;
  if (incoming.hostEpoch !== local.hostEpoch) {
    incomingWins = incoming.hostEpoch > local.hostEpoch;
  } else if (incoming.hostPeerId !== local.hostPeerId) {
    incomingWins = compareSplitBrainHost(local, incoming) > 0;
  } else {
    incomingWins = compareLamport(incoming.lamport, local.lamport) > 0;
  }

  const primary = incomingWins ? incoming : local;
  const secondary = incomingWins ? local : incoming;

  const chatById = new Map<string, RoomChatMessage>();
  for (const msg of secondary.recentChat) chatById.set(msg.id, msg);
  for (const msg of primary.recentChat) chatById.set(msg.id, msg);

  const mergedChat = Array.from(chatById.values())
    .sort((a, b) => a.sentAtMs - b.sentAtMs)
    .slice(-MAX_RECENT_CHAT);

  return {
    ...primary,
    recentChat: mergedChat,
  };
}
