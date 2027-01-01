/**
 * Smart Auto-Ducking controller:
 * Smoothly ducks active media volume to a configurable floor (default 35%) over 100 ms attack
 * when voice activity is detected, and smoothly releases back to 100% over 450 ms after speech ends.
 * Can directly drive a Web Audio GainNode and emits scalar multipliers (0..1) for iframe embeds.
 */
import type { AutoDuckingPrefs } from './types';

export const DEFAULT_AUTO_DUCKING_PREFS: AutoDuckingPrefs = {
  enabled: true,
  duckFloor: 0.35,
  attackMs: 100,
  releaseMs: 450,
};

export class AutoDucker {
  private prefs: AutoDuckingPrefs;
  private speechActive = false;
  private currentMultiplier = 1;
  private targetMultiplier = 1;
  private rampStartMultiplier = 1;
  private rampStartTime = 0;
  private rampDurationMs = 0;
  private rafId: number | null = null;
  private timerId: number | null = null;
  private releaseDelayTimer: number | null = null;
  private targetGainNode: GainNode | null = null;
  private readonly listeners = new Set<(multiplier: number) => void>();
  private destroyed = false;

  constructor(initialPrefs: Partial<AutoDuckingPrefs> = {}) {
    this.prefs = {
      ...DEFAULT_AUTO_DUCKING_PREFS,
      ...initialPrefs,
    };
  }

  getPrefs(): AutoDuckingPrefs {
    return this.prefs;
  }

  getCurrentMultiplier(): number {
    return this.currentMultiplier;
  }

  attachGainNode(gainNode: GainNode | null): void {
    this.targetGainNode = gainNode;
    if (gainNode) {
      this.syncGainNode(this.currentMultiplier, 0.015);
    }
  }

  updatePrefs(patch: Partial<AutoDuckingPrefs>): AutoDuckingPrefs {
    this.prefs = {
      enabled: patch.enabled ?? this.prefs.enabled,
      duckFloor: Math.max(0.05, Math.min(1, patch.duckFloor ?? this.prefs.duckFloor)),
      attackMs: Math.max(15, Math.min(1000, patch.attackMs ?? this.prefs.attackMs)),
      releaseMs: Math.max(50, Math.min(3000, patch.releaseMs ?? this.prefs.releaseMs)),
    };

    if (!this.prefs.enabled) {
      this.clearReleaseDelay();
      this.beginRamp(1, this.prefs.releaseMs);
    } else if (this.speechActive) {
      this.beginRamp(this.prefs.duckFloor, this.prefs.attackMs);
    }

    return this.prefs;
  }

  setSpeechActive(active: boolean): void {
    if (this.destroyed) return;
    if (this.speechActive === active) return;
    this.speechActive = active;

    if (!this.prefs.enabled) {
      return;
    }

    if (active) {
      this.clearReleaseDelay();
      this.beginRamp(this.prefs.duckFloor, this.prefs.attackMs);
    } else {
      // Short 120 ms hold before release so brief breaths between words don't pump video volume
      this.clearReleaseDelay();
      this.releaseDelayTimer = globalThis.setTimeout(() => {
        this.releaseDelayTimer = null;
        if (!this.speechActive && !this.destroyed) {
          this.beginRamp(1, this.prefs.releaseMs);
        }
      }, 120) as unknown as number;
    }
  }

  onMultiplierChange(cb: (multiplier: number) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private clearReleaseDelay(): void {
    if (this.releaseDelayTimer !== null) {
      globalThis.clearTimeout(this.releaseDelayTimer);
      this.releaseDelayTimer = null;
    }
  }

  private stopAnimation(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.timerId !== null) {
      globalThis.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private syncGainNode(value: number, timeConstantSec: number): void {
    if (!this.targetGainNode) return;
    try {
      const ctx = this.targetGainNode.context;
      this.targetGainNode.gain.setTargetAtTime(value, ctx.currentTime, Math.max(0.005, timeConstantSec));
    } catch {
      // Ignore if AudioContext is closed
    }
  }

  private emit(value: number): void {
    for (const cb of this.listeners) {
      cb(value);
    }
  }

  private beginRamp(target: number, durationMs: number): void {
    const clampedTarget = Math.max(0.05, Math.min(1, target));
    if (Math.abs(this.currentMultiplier - clampedTarget) < 0.002) {
      this.currentMultiplier = clampedTarget;
      this.targetMultiplier = clampedTarget;
      this.syncGainNode(clampedTarget, 0.01);
      this.emit(clampedTarget);
      this.stopAnimation();
      return;
    }

    this.rampStartMultiplier = this.currentMultiplier;
    this.targetMultiplier = clampedTarget;
    this.rampDurationMs = Math.max(15, durationMs);
    this.rampStartTime = typeof performance !== 'undefined' ? performance.now() : Date.now();

    // Smoothly schedule Web Audio GainNode ramp directly on the audio thread
    this.syncGainNode(clampedTarget, this.rampDurationMs / 3000);

    this.stopAnimation();
    this.scheduleStep();
  }

  private scheduleStep(): void {
    const tick = (): void => {
      this.rafId = null;
      this.timerId = null;
      if (this.destroyed) return;

      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsed = now - this.rampStartTime;
      const t = Math.max(0, Math.min(1, elapsed / this.rampDurationMs));
      // Smooth cubic ease-out curve for natural auditory feel
      const eased = 1 - Math.pow(1 - t, 3);
      const next =
        this.rampStartMultiplier + (this.targetMultiplier - this.rampStartMultiplier) * eased;

      const rounded = Math.round(next * 1000) / 1000;
      if (rounded !== this.currentMultiplier) {
        this.currentMultiplier = rounded;
        this.emit(rounded);
      }

      if (t < 1) {
        this.scheduleStep();
      } else if (this.currentMultiplier !== this.targetMultiplier) {
        this.currentMultiplier = this.targetMultiplier;
        this.emit(this.currentMultiplier);
      }
    };

    if (typeof requestAnimationFrame === 'function') {
      this.rafId = requestAnimationFrame(tick);
    } else {
      this.timerId = globalThis.setTimeout(tick, 16) as unknown as number;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearReleaseDelay();
    this.stopAnimation();
    this.targetGainNode = null;
    this.listeners.clear();
  }
}
