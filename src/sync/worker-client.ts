import {
  DEFAULT_CLOCK_INTERVALS,
  type ClockIntervalConfig,
  type ClockTickKind,
  type ClockWorkerCommand,
  type ClockWorkerTickMessage,
} from './clock.worker';

export type ClockTickListener = (tick: ClockWorkerTickMessage) => void;

/**
 * Manages the dedicated sync clock Web Worker so Host heartbeats (1 s),
 * Cristian probes (3 s), PLL ticks (250 ms), and Failover watchdogs (1 s)
 * resist browser background-tab 1 Hz timer throttling.
 *
 * Automatically falls back to in-thread `setInterval` timers in environments
 * where `typeof Worker === 'undefined'` (such as Vitest / jsdom).
 */
export class ClockWorkerClient {
  private worker: Worker | null = null;
  private usingWorker = false;
  private running = false;
  private isHost = false;
  private intervals: ClockIntervalConfig = { ...DEFAULT_CLOCK_INTERVALS };
  private readonly fallbackTimers = new Map<ClockTickKind, ReturnType<typeof setInterval>>();
  private readonly listeners = new Set<ClockTickListener>();

  constructor(preferWorker = true) {
    if (preferWorker && typeof globalThis.Worker === 'function') {
      try {
        const worker = new Worker(new URL('./clock.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = (event: MessageEvent<ClockWorkerTickMessage>) => {
          const msg = event.data;
          if (msg && msg.type === 'tick') {
            this.dispatchTick(msg);
          }
        };
        worker.onerror = () => {
          // If Worker script fails to load in a restricted WebView, fall back seamlessly
          this.teardownWorker();
          if (this.running) {
            this.scheduleFallbackTimers();
          }
        };
        this.worker = worker;
        this.usingWorker = true;
      } catch {
        this.worker = null;
        this.usingWorker = false;
      }
    }
  }

  public isUsingWorker(): boolean {
    return this.usingWorker && this.worker !== null;
  }

  public start(isHost: boolean, customIntervals?: Partial<ClockIntervalConfig>): void {
    this.running = true;
    this.isHost = isHost;
    this.intervals = {
      ...DEFAULT_CLOCK_INTERVALS,
      ...(customIntervals ?? {}),
    };

    if (this.worker && this.usingWorker) {
      const cmd: ClockWorkerCommand = {
        type: 'start',
        isHost,
        intervals: this.intervals,
      };
      this.worker.postMessage(cmd);
    } else {
      this.scheduleFallbackTimers();
    }
  }

  public setRole(isHost: boolean): void {
    if (this.isHost === isHost) return;
    this.isHost = isHost;
    if (!this.running) return;

    if (this.worker && this.usingWorker) {
      const cmd: ClockWorkerCommand = {
        type: 'set-role',
        isHost,
      };
      this.worker.postMessage(cmd);
    } else {
      this.scheduleFallbackTimers();
    }
  }

  public stop(): void {
    this.running = false;
    if (this.worker && this.usingWorker) {
      const cmd: ClockWorkerCommand = { type: 'stop' };
      this.worker.postMessage(cmd);
    }
    this.clearFallbackTimers();
  }

  public onTick(listener: ClockTickListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public destroy(): void {
    this.stop();
    this.teardownWorker();
    this.listeners.clear();
  }

  private dispatchTick(tick: ClockWorkerTickMessage): void {
    for (const listener of this.listeners) {
      listener(tick);
    }
  }

  private emitFallbackTick(kind: ClockTickKind): void {
    this.dispatchTick({
      type: 'tick',
      kind,
      nowMs: Date.now(),
      monotonicMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    });
  }

  private scheduleFallbackTimers(): void {
    this.clearFallbackTimers();
    if (!this.running) return;

    if (this.isHost) {
      this.fallbackTimers.set(
        'host-heartbeat',
        setInterval(() => this.emitFallbackTick('host-heartbeat'), this.intervals.hostHeartbeatMs)
      );
    } else {
      this.fallbackTimers.set(
        'cristian-probe',
        setInterval(() => this.emitFallbackTick('cristian-probe'), this.intervals.cristianProbeMs)
      );
      this.fallbackTimers.set(
        'pll-tick',
        setInterval(() => this.emitFallbackTick('pll-tick'), this.intervals.pllTickMs)
      );
    }

    this.fallbackTimers.set(
      'failover-watchdog',
      setInterval(() => this.emitFallbackTick('failover-watchdog'), this.intervals.failoverWatchdogMs)
    );
    this.fallbackTimers.set(
      'presence-beacon',
      setInterval(() => this.emitFallbackTick('presence-beacon'), this.intervals.presenceBeaconMs)
    );
  }

  private clearFallbackTimers(): void {
    for (const handle of this.fallbackTimers.values()) {
      clearInterval(handle);
    }
    this.fallbackTimers.clear();
  }

  private teardownWorker(): void {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      try {
        this.worker.terminate();
      } catch {
        // Ignore terminate errors
      }
      this.worker = null;
    }
    this.usingWorker = false;
  }
}
