import { generateMessageId } from '../transport/crypto';
import type {
  ClockSyncEstimate,
  CristianProbePayload,
  CristianReplyPayload,
} from './types';

export interface CristianSample {
  readonly offsetMs: number;
  readonly rttMs: number;
  readonly recordedAtMs: number;
}

export const DEFAULT_CRISTIAN_WINDOW_SIZE = 5;

export function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Computes raw Cristian / NTP four-timestamp offset and RTT:
 *   RTT    = max(0, (t4 - t1) - max(0, t3 - t2))
 *   offset = ((t2 - t1) + (t3 - t4)) / 2  (= hostTime - localTime)
 */
export function computeCristianSample(
  t1: number,
  t2: number,
  t3: number,
  t4: number
): CristianSample | null {
  if (
    !Number.isFinite(t1) ||
    !Number.isFinite(t2) ||
    !Number.isFinite(t3) ||
    !Number.isFinite(t4)
  ) {
    return null;
  }
  if (t4 < t1) {
    // Reject non-monotonic local clock jump
    return null;
  }

  const hostProcessingMs = Math.max(0, t3 - t2);
  const totalElapsedMs = t4 - t1;
  const rttMs = Math.max(0, totalElapsedMs - hostProcessingMs);
  const offsetMs = (t2 - t1 + (t3 - t4)) / 2;

  return {
    offsetMs,
    rttMs,
    recordedAtMs: t4,
  };
}

/**
 * 5-sample sliding median Cristian clock estimator rejecting network jitter spikes.
 */
export class CristianClockEstimator {
  private readonly windowSize: number;
  private readonly samples: CristianSample[] = [];
  private estimate: ClockSyncEstimate = {
    offsetMs: 0,
    rttMs: 0,
    jitterMs: 0,
    sampleCount: 0,
    lastUpdatedAtMs: 0,
  };

  constructor(windowSize = DEFAULT_CRISTIAN_WINDOW_SIZE) {
    this.windowSize = Math.max(1, windowSize);
  }

  public createProbe(localNowMs = Date.now()): CristianProbePayload {
    return {
      probeId: generateMessageId(),
      t1: localNowMs,
    };
  }

  public createReply(
    probe: CristianProbePayload,
    hostRecvMs: number,
    hostSendMs = Date.now()
  ): CristianReplyPayload {
    return {
      probeId: probe.probeId,
      t1: probe.t1,
      t2: hostRecvMs,
      t3: Math.max(hostRecvMs, hostSendMs),
    };
  }

  public recordReply(
    reply: CristianReplyPayload,
    localRecvMs = Date.now()
  ): ClockSyncEstimate {
    const sample = computeCristianSample(reply.t1, reply.t2, reply.t3, localRecvMs);
    if (!sample) return this.estimate;

    this.samples.push(sample);
    if (this.samples.length > this.windowSize) {
      this.samples.shift();
    }

    const offsets = this.samples.map((s) => s.offsetMs);
    const rtts = this.samples.map((s) => s.rttMs);
    const medianOffset = computeMedian(offsets);
    const medianRtt = computeMedian(rtts);

    let jitterMs = 0;
    if (rtts.length >= 2) {
      const deviations = rtts.map((r) => Math.abs(r - medianRtt));
      const meanAbsDev =
        deviations.reduce((sum, val) => sum + val, 0) / deviations.length;
      jitterMs = Math.round(meanAbsDev * 10) / 10;
    }

    this.estimate = {
      offsetMs: Math.round(medianOffset * 10) / 10,
      rttMs: Math.round(medianRtt * 10) / 10,
      jitterMs,
      sampleCount: this.samples.length,
      lastUpdatedAtMs: localRecvMs,
    };

    return this.estimate;
  }

  public getEstimate(): ClockSyncEstimate {
    return this.estimate;
  }

  public getSamples(): readonly CristianSample[] {
    return [...this.samples];
  }

  /**
   * Projects local wall-clock time into the Host's clock domain.
   */
  public estimateHostNowMs(localNowMs = Date.now()): number {
    return localNowMs + this.estimate.offsetMs;
  }

  public reset(): void {
    this.samples.length = 0;
    this.estimate = {
      offsetMs: 0,
      rttMs: 0,
      jitterMs: 0,
      sampleCount: 0,
      lastUpdatedAtMs: 0,
    };
  }
}
