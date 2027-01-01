export type ClockTickKind =
  | 'host-heartbeat'
  | 'cristian-probe'
  | 'pll-tick'
  | 'failover-watchdog'
  | 'presence-beacon';

export interface ClockIntervalConfig {
  readonly hostHeartbeatMs: number;
  readonly cristianProbeMs: number;
  readonly pllTickMs: number;
  readonly failoverWatchdogMs: number;
  readonly presenceBeaconMs: number;
}

export const DEFAULT_CLOCK_INTERVALS: ClockIntervalConfig = {
  hostHeartbeatMs: 1_000,
  cristianProbeMs: 3_000,
  pllTickMs: 250,
  failoverWatchdogMs: 1_000,
  presenceBeaconMs: 4_000,
};

export type ClockWorkerCommand =
  | {
      readonly type: 'start';
      readonly isHost: boolean;
      readonly intervals?: Partial<ClockIntervalConfig>;
    }
  | {
      readonly type: 'set-role';
      readonly isHost: boolean;
    }
  | {
      readonly type: 'stop';
    };

export interface ClockWorkerTickMessage {
  readonly type: 'tick';
  readonly kind: ClockTickKind;
  readonly nowMs: number;
  readonly monotonicMs: number;
}

const isWorkerContext =
  typeof self !== 'undefined' &&
  typeof (self as unknown as { document?: unknown }).document === 'undefined' &&
  typeof (self as unknown as DedicatedWorkerGlobalScope).postMessage === 'function';

if (isWorkerContext) {
  const workerScope = self as unknown as DedicatedWorkerGlobalScope;
  let running = false;
  let isHost = false;
  let intervals: ClockIntervalConfig = { ...DEFAULT_CLOCK_INTERVALS };
  const timers = new Map<ClockTickKind, ReturnType<typeof setInterval>>();

  const emitTick = (kind: ClockTickKind): void => {
    const msg: ClockWorkerTickMessage = {
      type: 'tick',
      kind,
      nowMs: Date.now(),
      monotonicMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
    workerScope.postMessage(msg);
  };

  const clearAllTimers = (): void => {
    for (const handle of timers.values()) {
      clearInterval(handle);
    }
    timers.clear();
  };

  const scheduleTimers = (): void => {
    clearAllTimers();
    if (!running) return;

    if (isHost) {
      timers.set(
        'host-heartbeat',
        setInterval(() => emitTick('host-heartbeat'), intervals.hostHeartbeatMs)
      );
    } else {
      timers.set(
        'cristian-probe',
        setInterval(() => emitTick('cristian-probe'), intervals.cristianProbeMs)
      );
      timers.set(
        'pll-tick',
        setInterval(() => emitTick('pll-tick'), intervals.pllTickMs)
      );
    }

    timers.set(
      'failover-watchdog',
      setInterval(() => emitTick('failover-watchdog'), intervals.failoverWatchdogMs)
    );
    timers.set(
      'presence-beacon',
      setInterval(() => emitTick('presence-beacon'), intervals.presenceBeaconMs)
    );
  };

  workerScope.addEventListener('message', (event: MessageEvent<ClockWorkerCommand>) => {
    const cmd = event.data;
    if (!cmd || typeof cmd !== 'object') return;

    switch (cmd.type) {
      case 'start':
        running = true;
        isHost = cmd.isHost;
        intervals = {
          ...DEFAULT_CLOCK_INTERVALS,
          ...(cmd.intervals ?? {}),
        };
        scheduleTimers();
        break;

      case 'set-role':
        isHost = cmd.isHost;
        if (running) {
          scheduleTimers();
        }
        break;

      case 'stop':
        running = false;
        clearAllTimers();
        break;
    }
  });
}
