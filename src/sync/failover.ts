import type { ParticipantState, ReplicatedRoomSnapshot } from './types';

export const HOST_HEARTBEAT_TIMEOUT_MS = 4_500;
export const FAILOVER_RANK_STAGGER_MS = 1_500;

function roleFailoverPriority(role: ParticipantState['role']): number {
  switch (role) {
    case 'host':
      return 0;
    case 'co-host':
      return 1;
    case 'viewer':
    default:
      return 2;
  }
}

/**
 * Deterministically ranks connected peers eligible to assume Host authority:
 *  1. Co-Hosts before Viewers
 *  2. Longest-connected peer first (earliest `joinedAtMs`)
 *  3. Lexicographical `peerId` tie-breaker
 */
export function rankHostCandidates(
  participants: readonly ParticipantState[],
  excludedHostPeerId: string
): readonly ParticipantState[] {
  return participants
    .filter((p) => p.isConnected && p.peerId !== excludedHostPeerId)
    .sort((a, b) => {
      const roleDiff = roleFailoverPriority(a.role) - roleFailoverPriority(b.role);
      if (roleDiff !== 0) return roleDiff;
      if (a.joinedAtMs !== b.joinedAtMs) return a.joinedAtMs - b.joinedAtMs;
      return a.peerId < b.peerId ? -1 : a.peerId > b.peerId ? 1 : 0;
    });
}

/**
 * Returns the deterministic successor Host (longest-connected Co-Host, else longest-connected Peer).
 */
export function selectNextHost(
  participants: readonly ParticipantState[],
  currentHostPeerId: string
): ParticipantState | null {
  const ranked = rankHostCandidates(participants, currentHostPeerId);
  return ranked[0] ?? null;
}

export interface FailoverEvaluationInput {
  readonly snapshot: ReplicatedRoomSnapshot;
  readonly localPeerId: string;
  readonly nowMs: number;
  readonly hostExplicitlyLeft?: boolean;
}

export interface FailoverDecision {
  readonly shouldClaim: boolean;
  readonly isHostTimedOut: boolean;
  readonly elapsedSinceHeartbeatMs: number;
  readonly newEpoch: number;
  readonly selectedNextHostPeerId: string | null;
  readonly localCandidateRank: number;
}

/**
 * Monitors Host liveness via heartbeats (`>4.5 s` timeout) or explicit Host leave,
 * deterministically electing the longest-connected Co-Host/Peer with ranked stagger
 * to prevent split-brain while surviving simultaneous multi-peer disconnects.
 */
export class HostFailoverWatchdog {
  private readonly timeoutMs: number;
  private readonly rankStaggerMs: number;
  private lastHostHeartbeatAtMs: number;
  private hostLeftDetectedAtMs: number | null = null;
  private lastObservedEpoch = 0;

  constructor(
    timeoutMs = HOST_HEARTBEAT_TIMEOUT_MS,
    rankStaggerMs = FAILOVER_RANK_STAGGER_MS,
    initialNowMs = Date.now()
  ) {
    this.timeoutMs = timeoutMs;
    this.rankStaggerMs = rankStaggerMs;
    this.lastHostHeartbeatAtMs = initialNowMs;
  }

  public recordHostHeartbeat(nowMs = Date.now(), hostEpoch?: number): void {
    this.lastHostHeartbeatAtMs = nowMs;
    this.hostLeftDetectedAtMs = null;
    if (hostEpoch !== undefined && hostEpoch > this.lastObservedEpoch) {
      this.lastObservedEpoch = hostEpoch;
    }
  }

  public markHostDisconnected(nowMs = Date.now()): void {
    if (this.hostLeftDetectedAtMs === null) {
      this.hostLeftDetectedAtMs = nowMs;
    }
  }

  public reset(nowMs = Date.now()): void {
    this.lastHostHeartbeatAtMs = nowMs;
    this.hostLeftDetectedAtMs = null;
    this.lastObservedEpoch = 0;
  }

  public getLastHostHeartbeatAtMs(): number {
    return this.lastHostHeartbeatAtMs;
  }

  public evaluate(input: FailoverEvaluationInput): FailoverDecision {
    const { snapshot, localPeerId, nowMs, hostExplicitlyLeft } = input;

    if (this.lastObservedEpoch === 0) {
      this.lastObservedEpoch = snapshot.hostEpoch;
    } else if (snapshot.hostEpoch > this.lastObservedEpoch) {
      this.lastObservedEpoch = snapshot.hostEpoch;
      this.lastHostHeartbeatAtMs = nowMs;
      this.hostLeftDetectedAtMs = null;
    }

    if (snapshot.hostPeerId === localPeerId) {
      return {
        shouldClaim: false,
        isHostTimedOut: false,
        elapsedSinceHeartbeatMs: 0,
        newEpoch: snapshot.hostEpoch,
        selectedNextHostPeerId: localPeerId,
        localCandidateRank: -1,
      };
    }

    if (hostExplicitlyLeft) {
      this.markHostDisconnected(nowMs);
    }

    const elapsedSinceHeartbeatMs = Math.max(0, nowMs - this.lastHostHeartbeatAtMs);
    const explicitLeft = this.hostLeftDetectedAtMs !== null;
    const isHostTimedOut = explicitLeft || elapsedSinceHeartbeatMs > this.timeoutMs;

    const ranked = rankHostCandidates(snapshot.participants, snapshot.hostPeerId);
    const localCandidateRank = ranked.findIndex((p) => p.peerId === localPeerId);
    const selectedNextHostPeerId = ranked[0]?.peerId ?? null;

    if (!isHostTimedOut || localCandidateRank === -1) {
      return {
        shouldClaim: false,
        isHostTimedOut,
        elapsedSinceHeartbeatMs,
        newEpoch: snapshot.hostEpoch + 1,
        selectedNextHostPeerId,
        localCandidateRank,
      };
    }

    // Rank 0 claims immediately upon timeout or explicit Host leave;
    // Rank k > 0 waits `k * rankStaggerMs` in case higher-ranked candidates also dropped.
    let overdueMs: number;
    if (explicitLeft && this.hostLeftDetectedAtMs !== null) {
      overdueMs = Math.max(0, nowMs - this.hostLeftDetectedAtMs);
    } else {
      overdueMs = Math.max(0, elapsedSinceHeartbeatMs - this.timeoutMs);
    }

    const requiredStaggerMs = localCandidateRank * this.rankStaggerMs;
    const shouldClaim = overdueMs >= requiredStaggerMs;

    return {
      shouldClaim,
      isHostTimedOut,
      elapsedSinceHeartbeatMs,
      newEpoch: snapshot.hostEpoch + 1,
      selectedNextHostPeerId,
      localCandidateRank,
    };
  }
}
