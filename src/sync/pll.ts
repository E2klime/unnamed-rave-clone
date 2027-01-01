import type {
  ClockSyncEstimate,
  DriftStrictness,
  LocalSyncDiagnostics,
  ParticipantState,
  PlaybackReference,
  PllTier,
} from './types';

export interface PllPresetConfig {
  readonly deadzoneMs: number;
  readonly hysteresisExitMs: number;
  readonly hardSeekMs: number;
  readonly behindMinMultiplier: number;
  readonly behindMaxMultiplier: number;
  readonly aheadMinMultiplier: number;
  readonly aheadMaxMultiplier: number;
}

export const PLL_PRESETS: Readonly<Record<DriftStrictness, PllPresetConfig>> = {
  strict: {
    deadzoneMs: 100,
    hysteresisExitMs: 25,
    hardSeekMs: 1_000,
    behindMinMultiplier: 1.05,
    behindMaxMultiplier: 1.1,
    aheadMinMultiplier: 0.91,
    aheadMaxMultiplier: 0.95,
  },
  balanced: {
    deadzoneMs: 120,
    hysteresisExitMs: 35,
    hardSeekMs: 1_500,
    behindMinMultiplier: 1.04,
    behindMaxMultiplier: 1.08,
    aheadMinMultiplier: 0.93,
    aheadMaxMultiplier: 0.96,
  },
  relaxed: {
    deadzoneMs: 400,
    hysteresisExitMs: 80,
    hardSeekMs: 2_500,
    behindMinMultiplier: 1.03,
    behindMaxMultiplier: 1.06,
    aheadMinMultiplier: 0.94,
    aheadMaxMultiplier: 0.97,
  },
};

export const INITIAL_HARD_SEEK_COOLDOWN_MS = 1_500;
export const MAX_HARD_SEEK_COOLDOWN_MS = 12_000;
const COOLDOWN_RESET_LOCKED_MS = 10_000;

export interface PllEvaluationInput {
  readonly reference: PlaybackReference;
  readonly localPositionSeconds: number;
  readonly localPlaybackRate: number;
  readonly localNowMs: number;
  readonly clockEstimate: ClockSyncEstimate;
  readonly canSetPlaybackRate?: boolean;
  readonly canSeek?: boolean;
  readonly localLiveLatencySeconds?: number;
  readonly alignLiveDelayToSlowest?: boolean;
}

export interface PllEvaluationDecision {
  readonly tier: PllTier;
  /** Signed drift in ms: positive = local is ahead of host, negative = local is behind host */
  readonly driftMs: number;
  readonly targetPositionSeconds: number;
  readonly shouldSeek: boolean;
  readonly seekTargetSeconds: number | null;
  readonly desiredPlaybackRate: number;
  readonly shouldChangeRate: boolean;
  readonly hardSeekBlockedByCooldown: boolean;
  readonly liveAlignmentDelaySeconds: number | null;
  readonly diagnostics: LocalSyncDiagnostics;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Computes the slowest connected peer's live edge latency (seconds) for Anti-Spoiler Live Sync.
 * Returns `null` if no valid live latency telemetry is available.
 */
export function computeSlowestLiveLatencySeconds(
  participants: readonly ParticipantState[]
): number | null {
  let maxLatency: number | null = null;
  for (const p of participants) {
    if (!p.isConnected) continue;
    if (
      typeof p.liveLatencySeconds === 'number' &&
      Number.isFinite(p.liveLatencySeconds) &&
      p.liveLatencySeconds >= 0 &&
      p.liveLatencySeconds <= 120
    ) {
      maxLatency =
        maxLatency === null
          ? p.liveLatencySeconds
          : Math.max(maxLatency, p.liveLatencySeconds);
    }
  }
  return maxLatency === null ? null : Math.round(maxLatency * 100) / 100;
}

/**
 * Computes exact target timeline position (seconds) from a Host `PlaybackReference`.
 */
export function projectTargetPositionSeconds(
  reference: PlaybackReference,
  clockEstimate: ClockSyncEstimate,
  localNowMs: number,
  audioOffsetMs: number
): number {
  const hostNowMs = localNowMs + clockEstimate.offsetMs;
  const elapsedSeconds =
    reference.status === 'playing'
      ? Math.max(0, (hostNowMs - reference.referenceHostTimeMs) / 1000)
      : 0;

  // Before the first Cristian probe completes, compensate transit latency with RTT/2 if known
  const uncalibratedRttHalfSec =
    clockEstimate.sampleCount === 0 && clockEstimate.rttMs > 0
      ? clockEstimate.rttMs / 2000
      : 0;

  const audioOffsetSec = audioOffsetMs / 1000;
  const projected =
    reference.positionSeconds +
    elapsedSeconds * reference.playbackRate +
    uncalibratedRttHalfSec +
    audioOffsetSec;

  return Math.max(0, projected);
}

/**
 * 3-tier smooth PLL drift correction engine:
 *  - Tier 1 (Deadzone): |Δt| < deadzoneMs (120 ms balanced) with hysteresis exit (< 35 ms)
 *  - Tier 2 (PLL Nudge): 120..1500 ms -> ramps playbackRate (1.04x-1.08x behind / 0.93x-0.96x ahead)
 *  - Tier 3 (Guarded Hard Seek): >= 1500 ms -> seekTo(target + RTT/2 + audioOffset) with
 *    exponential cooldown (1.5 s -> 3 s -> 6 s -> 12 s)
 *  - Anti-Spoiler Live Delay Alignment for live streams exposing broadcaster latency
 */
export class PllSyncEngine {
  private strictness: DriftStrictness = 'balanced';
  private audioOffsetMs = 0;
  private isNudging = false;
  private lastHardSeekAtMs: number | null = null;
  private hardSeekCooldownMs = INITIAL_HARD_SEEK_COOLDOWN_MS;
  private consecutiveHardSeeks = 0;
  private lockedSinceMs: number | null = null;
  private lastDiagnostics: LocalSyncDiagnostics;

  constructor(strictness: DriftStrictness = 'balanced', audioOffsetMs = 0) {
    this.strictness = strictness;
    this.audioOffsetMs = clamp(audioOffsetMs, -1_000, 2_000);
    this.lastDiagnostics = this.createEmptyDiagnostics();
  }

  public setStrictness(strictness: DriftStrictness): void {
    this.strictness = strictness;
  }

  public getStrictness(): DriftStrictness {
    return this.strictness;
  }

  public setAudioOffsetMs(offsetMs: number): void {
    this.audioOffsetMs = clamp(Math.round(offsetMs), -1_000, 2_000);
  }

  public getAudioOffsetMs(): number {
    return this.audioOffsetMs;
  }

  public getDiagnostics(): LocalSyncDiagnostics {
    return this.lastDiagnostics;
  }

  public resetCooldown(): void {
    this.lastHardSeekAtMs = null;
    this.hardSeekCooldownMs = INITIAL_HARD_SEEK_COOLDOWN_MS;
    this.consecutiveHardSeeks = 0;
    this.isNudging = false;
    this.lockedSinceMs = null;
  }

  /**
   * Computes an immediate manual "Snap to Host" target, resetting seek backoff.
   */
  public computeSnapTarget(
    reference: PlaybackReference,
    clockEstimate: ClockSyncEstimate,
    localNowMs = Date.now()
  ): number {
    this.resetCooldown();
    const baseTarget = projectTargetPositionSeconds(
      reference,
      clockEstimate,
      localNowMs,
      this.audioOffsetMs
    );
    const seekLeadSec =
      reference.status === 'playing'
        ? Math.min(0.4, Math.max(0, clockEstimate.rttMs) / 2000)
        : 0;
    this.lastHardSeekAtMs = localNowMs;
    return Math.max(0, baseTarget + seekLeadSec);
  }

  public evaluate(input: PllEvaluationInput): PllEvaluationDecision {
    const preset = PLL_PRESETS[this.strictness];
    const baseRate = clamp(input.reference.playbackRate || 1, 0.25, 2.0);
    const canSetRate = input.canSetPlaybackRate ?? true;
    const canSeek = input.canSeek ?? true;

    // Anti-Spoiler Live Delay Alignment mode for live streams
    const isLiveWithTarget =
      Boolean(input.reference.media?.isLive) &&
      Boolean(input.alignLiveDelayToSlowest) &&
      typeof input.reference.targetLiveLatencySeconds === 'number' &&
      typeof input.localLiveLatencySeconds === 'number';

    if (isLiveWithTarget) {
      return this.evaluateLiveStreamAlignment(input, preset, baseRate, canSetRate, canSeek);
    }

    const targetPositionSeconds = projectTargetPositionSeconds(
      input.reference,
      input.clockEstimate,
      input.localNowMs,
      this.audioOffsetMs
    );

    const driftMs = Math.round((input.localPositionSeconds - targetPositionSeconds) * 1000);
    const absDriftMs = Math.abs(driftMs);

    // When paused or waiting on buffer, do not run PLL speed nudges; only snap if far off
    if (input.reference.status !== 'playing') {
      this.isNudging = false;
      const shouldSnapPaused = canSeek && absDriftMs >= Math.max(300, preset.deadzoneMs * 2);
      const cooldownActive =
        this.lastHardSeekAtMs !== null &&
        input.localNowMs - this.lastHardSeekAtMs < this.hardSeekCooldownMs;
      const doSeek = shouldSnapPaused && !cooldownActive;
      if (doSeek) {
        this.recordHardSeek(input.localNowMs);
      }
      const tier: PllTier = doSeek ? 'hard-seek' : 'deadzone';
      const diagnostics = this.buildDiagnostics({
        driftMs,
        targetPositionSeconds,
        localPositionSeconds: input.localPositionSeconds,
        activePllTier: tier,
        appliedPlaybackRate: baseRate,
        clockEstimate: input.clockEstimate,
        isLockedInSync: absDriftMs < preset.deadzoneMs,
        liveAlignmentDelaySeconds: null,
      });
      return {
        tier,
        driftMs,
        targetPositionSeconds,
        shouldSeek: doSeek,
        seekTargetSeconds: doSeek ? targetPositionSeconds : null,
        desiredPlaybackRate: baseRate,
        shouldChangeRate: Math.abs(input.localPlaybackRate - baseRate) > 0.005,
        hardSeekBlockedByCooldown: shouldSnapPaused && cooldownActive,
        liveAlignmentDelaySeconds: null,
        diagnostics,
      };
    }

    // Tier 3: Guarded Hard Seek (|Δt| >= hardSeekMs)
    if (absDriftMs >= preset.hardSeekMs) {
      const elapsedSinceLastSeek =
        this.lastHardSeekAtMs === null
          ? Number.POSITIVE_INFINITY
          : input.localNowMs - this.lastHardSeekAtMs;
      const cooldownElapsed = elapsedSinceLastSeek >= this.hardSeekCooldownMs;

      if (canSeek && cooldownElapsed) {
        this.isNudging = false;
        this.lockedSinceMs = null;
        this.recordHardSeek(input.localNowMs);
        const rttHalfCompensationSec = Math.min(
          0.5,
          Math.max(0, input.clockEstimate.rttMs) / 2000
        );
        const seekTargetSeconds = Math.max(
          0,
          targetPositionSeconds + rttHalfCompensationSec
        );
        const diagnostics = this.buildDiagnostics({
          driftMs,
          targetPositionSeconds,
          localPositionSeconds: input.localPositionSeconds,
          activePllTier: 'hard-seek',
          appliedPlaybackRate: baseRate,
          clockEstimate: input.clockEstimate,
          isLockedInSync: false,
          liveAlignmentDelaySeconds: null,
        });
        return {
          tier: 'hard-seek',
          driftMs,
          targetPositionSeconds,
          shouldSeek: true,
          seekTargetSeconds,
          desiredPlaybackRate: baseRate,
          shouldChangeRate: Math.abs(input.localPlaybackRate - baseRate) > 0.005,
          hardSeekBlockedByCooldown: false,
          liveAlignmentDelaySeconds: null,
          diagnostics,
        };
      }

      // Hard seek is gated by cooldown or unsupported: fall through to max PLL nudge
      if (canSetRate) {
        this.isNudging = true;
        this.lockedSinceMs = null;
        const multiplier =
          driftMs < 0 ? preset.behindMaxMultiplier : preset.aheadMinMultiplier;
        const desiredRate = round3(clamp(baseRate * multiplier, 0.25, 2.0));
        const diagnostics = this.buildDiagnostics({
          driftMs,
          targetPositionSeconds,
          localPositionSeconds: input.localPositionSeconds,
          activePllTier: 'pll-nudge',
          appliedPlaybackRate: desiredRate,
          clockEstimate: input.clockEstimate,
          isLockedInSync: false,
          liveAlignmentDelaySeconds: null,
        });
        return {
          tier: 'pll-nudge',
          driftMs,
          targetPositionSeconds,
          shouldSeek: false,
          seekTargetSeconds: null,
          desiredPlaybackRate: desiredRate,
          shouldChangeRate: Math.abs(input.localPlaybackRate - desiredRate) > 0.005,
          hardSeekBlockedByCooldown: canSeek && !cooldownElapsed,
          liveAlignmentDelaySeconds: null,
          diagnostics,
        };
      }
    }

    // Tier 1 (Deadzone with hysteresis) vs Tier 2 (PLL Smooth Rate Nudge)
    const shouldStayDeadzone = this.isNudging
      ? absDriftMs < preset.hysteresisExitMs
      : absDriftMs < preset.deadzoneMs;

    if (shouldStayDeadzone || !canSetRate) {
      this.isNudging = false;
      if (this.lockedSinceMs === null) {
        this.lockedSinceMs = input.localNowMs;
      } else if (
        this.consecutiveHardSeeks > 0 &&
        input.localNowMs - this.lockedSinceMs >= COOLDOWN_RESET_LOCKED_MS
      ) {
        this.consecutiveHardSeeks = 0;
        this.hardSeekCooldownMs = INITIAL_HARD_SEEK_COOLDOWN_MS;
      }

      const diagnostics = this.buildDiagnostics({
        driftMs,
        targetPositionSeconds,
        localPositionSeconds: input.localPositionSeconds,
        activePllTier: 'deadzone',
        appliedPlaybackRate: baseRate,
        clockEstimate: input.clockEstimate,
        isLockedInSync: absDriftMs < preset.deadzoneMs,
        liveAlignmentDelaySeconds: null,
      });

      return {
        tier: 'deadzone',
        driftMs,
        targetPositionSeconds,
        shouldSeek: false,
        seekTargetSeconds: null,
        desiredPlaybackRate: baseRate,
        shouldChangeRate: Math.abs(input.localPlaybackRate - baseRate) > 0.005,
        hardSeekBlockedByCooldown: false,
        liveAlignmentDelaySeconds: null,
        diagnostics,
      };
    }

    // Tier 2: Smooth proportional PLL nudge
    this.isNudging = true;
    this.lockedSinceMs = null;

    const span = Math.max(1, preset.hardSeekMs - preset.hysteresisExitMs);
    const ratio = clamp((absDriftMs - preset.hysteresisExitMs) / span, 0, 1);

    let multiplier: number;
    if (driftMs < 0) {
      // Local is behind host -> ramp 1.04x .. 1.08x
      multiplier =
        preset.behindMinMultiplier +
        ratio * (preset.behindMaxMultiplier - preset.behindMinMultiplier);
    } else {
      // Local is ahead of host -> ramp 0.96x .. 0.93x
      multiplier =
        preset.aheadMaxMultiplier -
        ratio * (preset.aheadMaxMultiplier - preset.aheadMinMultiplier);
    }

    const desiredRate = round3(clamp(baseRate * multiplier, 0.25, 2.0));
    const diagnostics = this.buildDiagnostics({
      driftMs,
      targetPositionSeconds,
      localPositionSeconds: input.localPositionSeconds,
      activePllTier: 'pll-nudge',
      appliedPlaybackRate: desiredRate,
      clockEstimate: input.clockEstimate,
      isLockedInSync: false,
      liveAlignmentDelaySeconds: null,
    });

    return {
      tier: 'pll-nudge',
      driftMs,
      targetPositionSeconds,
      shouldSeek: false,
      seekTargetSeconds: null,
      desiredPlaybackRate: desiredRate,
      shouldChangeRate: Math.abs(input.localPlaybackRate - desiredRate) > 0.005,
      hardSeekBlockedByCooldown: false,
      liveAlignmentDelaySeconds: null,
      diagnostics,
    };
  }

  private evaluateLiveStreamAlignment(
    input: PllEvaluationInput,
    preset: PllPresetConfig,
    baseRate: number,
    canSetRate: boolean,
    canSeek: boolean
  ): PllEvaluationDecision {
    const targetLatency = input.reference.targetLiveLatencySeconds!;
    const localLatency = input.localLiveLatencySeconds!;
    // Positive delta means local is ahead (lower latency than slowest peer -> spoiler risk!)
    const aheadSeconds = targetLatency - localLatency;
    const driftMs = Math.round(aheadSeconds * 1000);
    const absDriftMs = Math.abs(driftMs);
    const targetPositionSeconds = Math.max(0, input.localPositionSeconds - aheadSeconds);

    // If local is ahead of slowest peer by >= 2s and player supports DVR seek, seek back
    if (aheadSeconds >= 2.0 && canSeek) {
      const cooldownElapsed =
        this.lastHardSeekAtMs === null ||
        input.localNowMs - this.lastHardSeekAtMs >= this.hardSeekCooldownMs;
      if (cooldownElapsed) {
        this.recordHardSeek(input.localNowMs);
        const diagnostics = this.buildDiagnostics({
          driftMs,
          targetPositionSeconds,
          localPositionSeconds: input.localPositionSeconds,
          activePllTier: 'hard-seek',
          appliedPlaybackRate: baseRate,
          clockEstimate: input.clockEstimate,
          isLockedInSync: false,
          liveAlignmentDelaySeconds: targetLatency,
        });
        return {
          tier: 'hard-seek',
          driftMs,
          targetPositionSeconds,
          shouldSeek: true,
          seekTargetSeconds: targetPositionSeconds,
          desiredPlaybackRate: baseRate,
          shouldChangeRate: Math.abs(input.localPlaybackRate - baseRate) > 0.005,
          hardSeekBlockedByCooldown: false,
          liveAlignmentDelaySeconds: targetLatency,
          diagnostics,
        };
      }
    }

    // If local is moderately ahead (0.35s..2s) and can adjust rate, gently slow down
    if (aheadSeconds >= 0.35 && canSetRate) {
      const desiredRate = round3(clamp(baseRate * preset.aheadMaxMultiplier, 0.25, 2.0));
      const diagnostics = this.buildDiagnostics({
        driftMs,
        targetPositionSeconds,
        localPositionSeconds: input.localPositionSeconds,
        activePllTier: 'pll-nudge',
        appliedPlaybackRate: desiredRate,
        clockEstimate: input.clockEstimate,
        isLockedInSync: false,
        liveAlignmentDelaySeconds: targetLatency,
      });
      return {
        tier: 'pll-nudge',
        driftMs,
        targetPositionSeconds,
        shouldSeek: false,
        seekTargetSeconds: null,
        desiredPlaybackRate: desiredRate,
        shouldChangeRate: Math.abs(input.localPlaybackRate - desiredRate) > 0.005,
        hardSeekBlockedByCooldown: false,
        liveAlignmentDelaySeconds: targetLatency,
        diagnostics,
      };
    }

    const diagnostics = this.buildDiagnostics({
      driftMs,
      targetPositionSeconds,
      localPositionSeconds: input.localPositionSeconds,
      activePllTier: 'deadzone',
      appliedPlaybackRate: baseRate,
      clockEstimate: input.clockEstimate,
      isLockedInSync: absDriftMs < Math.max(350, preset.deadzoneMs),
      liveAlignmentDelaySeconds: targetLatency,
    });

    return {
      tier: 'deadzone',
      driftMs,
      targetPositionSeconds,
      shouldSeek: false,
      seekTargetSeconds: null,
      desiredPlaybackRate: baseRate,
      shouldChangeRate: Math.abs(input.localPlaybackRate - baseRate) > 0.005,
      hardSeekBlockedByCooldown: false,
      liveAlignmentDelaySeconds: targetLatency,
      diagnostics,
    };
  }

  private recordHardSeek(nowMs: number): void {
    this.lastHardSeekAtMs = nowMs;
    const exponent = Math.min(this.consecutiveHardSeeks, 4);
    this.hardSeekCooldownMs = Math.min(
      MAX_HARD_SEEK_COOLDOWN_MS,
      INITIAL_HARD_SEEK_COOLDOWN_MS * 2 ** exponent
    );
    this.consecutiveHardSeeks += 1;
  }

  private buildDiagnostics(params: {
    readonly driftMs: number;
    readonly targetPositionSeconds: number;
    readonly localPositionSeconds: number;
    readonly activePllTier: PllTier;
    readonly appliedPlaybackRate: number;
    readonly clockEstimate: ClockSyncEstimate;
    readonly isLockedInSync: boolean;
    readonly liveAlignmentDelaySeconds: number | null;
  }): LocalSyncDiagnostics {
    this.lastDiagnostics = {
      driftMs: params.driftMs,
      targetPositionSeconds: Math.round(params.targetPositionSeconds * 1000) / 1000,
      localPositionSeconds: Math.round(params.localPositionSeconds * 1000) / 1000,
      activePllTier: params.activePllTier,
      appliedPlaybackRate: params.appliedPlaybackRate,
      audioOffsetMs: this.audioOffsetMs,
      strictness: this.strictness,
      clockEstimate: params.clockEstimate,
      lastHardSeekAtMs: this.lastHardSeekAtMs,
      hardSeekCooldownMs: this.hardSeekCooldownMs,
      isLockedInSync: params.isLockedInSync,
      liveAlignmentDelaySeconds: params.liveAlignmentDelaySeconds,
    };
    return this.lastDiagnostics;
  }

  private createEmptyDiagnostics(): LocalSyncDiagnostics {
    return {
      driftMs: 0,
      targetPositionSeconds: 0,
      localPositionSeconds: 0,
      activePllTier: 'deadzone',
      appliedPlaybackRate: 1,
      audioOffsetMs: this.audioOffsetMs,
      strictness: this.strictness,
      clockEstimate: {
        offsetMs: 0,
        rttMs: 0,
        jitterMs: 0,
        sampleCount: 0,
        lastUpdatedAtMs: 0,
      },
      lastHardSeekAtMs: null,
      hardSeekCooldownMs: INITIAL_HARD_SEEK_COOLDOWN_MS,
      isLockedInSync: true,
      liveAlignmentDelaySeconds: null,
    };
  }
}
