/**
 * Real-time Web Audio AnalyserNode dBFS level meter, VAD noise-gate with hysteresis + hold,
 * and Opus SDP parameter helper (usedtx=1;useinbandfec=1).
 */

export const MIN_DBFS = -90;
export const MAX_DBFS = 0;

export interface VadReading {
  /** Measured RMS level in dBFS (-90..0). */
  readonly levelDb: number;
  /** Whether speech gate is currently open (after hysteresis and hold). */
  readonly isSpeaking: boolean;
}

export interface VadMonitorOptions {
  /** Initial noise-gate threshold in dBFS (default -45). */
  thresholdDb?: number;
  /** Hysteresis below threshold before starting hold countdown (default 3 dB). */
  hysteresisDb?: number;
  /** Hold time in ms before closing gate after level drops below threshold (default 260 ms). */
  holdMs?: number;
  /** Smoothing factor for display meter (0..1, higher = smoother, default 0.35). */
  meterSmoothing?: number;
}

/**
 * Compute real dBFS (-90..0) from an AnalyserNode's float time-domain samples.
 */
export function measureAnalyserDb(analyser: AnalyserNode, scratchBuffer: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(scratchBuffer);
  let sumSquares = 0;
  for (let i = 0; i < scratchBuffer.length; i += 1) {
    const sample = scratchBuffer[i];
    sumSquares += sample * sample;
  }
  const rms = Math.sqrt(sumSquares / scratchBuffer.length);
  if (rms <= 1e-5) {
    return MIN_DBFS;
  }
  const db = 20 * Math.log10(rms);
  return Math.max(MIN_DBFS, Math.min(MAX_DBFS, db));
}

/**
 * Monitors an AudioNode / MediaStream via AnalyserNode to produce smooth dBFS levels
 * and glitch-free Voice Activity Detection with hysteresis and release hold.
 */
export class VadMonitor {
  private readonly analyser: AnalyserNode;
  private readonly samples: Float32Array<ArrayBuffer>;
  private thresholdDb: number;
  private readonly hysteresisDb: number;
  private readonly holdMs: number;
  private readonly meterSmoothing: number;

  private smoothedDb = MIN_DBFS;
  private speaking = false;
  private lastAboveThresholdAt = 0;

  constructor(audioContext: AudioContext, options: VadMonitorOptions = {}) {
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.2;
    this.samples = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));

    this.thresholdDb = options.thresholdDb ?? -45;
    this.hysteresisDb = options.hysteresisDb ?? 3;
    this.holdMs = options.holdMs ?? 260;
    this.meterSmoothing = options.meterSmoothing ?? 0.35;
  }

  get node(): AnalyserNode {
    return this.analyser;
  }

  setThresholdDb(db: number): void {
    this.thresholdDb = Math.max(-70, Math.min(-10, db));
  }

  getThresholdDb(): number {
    return this.thresholdDb;
  }

  sample(nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()): VadReading {
    const rawDb = measureAnalyserDb(this.analyser, this.samples);
    this.smoothedDb =
      this.smoothedDb * this.meterSmoothing + rawDb * (1 - this.meterSmoothing);

    const openThreshold = this.thresholdDb;
    const keepOpenThreshold = this.thresholdDb - this.hysteresisDb;

    if (rawDb >= openThreshold || (this.speaking && rawDb >= keepOpenThreshold)) {
      this.speaking = true;
      this.lastAboveThresholdAt = nowMs;
    } else if (this.speaking && nowMs - this.lastAboveThresholdAt >= this.holdMs) {
      this.speaking = false;
    }

    return {
      levelDb: Math.round(this.smoothedDb * 10) / 10,
      isSpeaking: this.speaking,
    };
  }

  reset(): void {
    this.smoothedDb = MIN_DBFS;
    this.speaking = false;
    this.lastAboveThresholdAt = 0;
  }
}

/**
 * Tune Opus `a=fmtp` parameters in an SDP offer/answer for voice quality and bandwidth efficiency:
 * always enables in-band FEC (`useinbandfec=1`) and toggles `usedtx=1` + low-bitrate voice cap when enabled.
 */
export function applyOpusVoiceSdpParams(sdp: string, enableDtxLowBandwidth: boolean): string {
  const lines = sdp.split(/\r?\n/);
  let opusPayloadType: string | null = null;

  for (const line of lines) {
    const rtpmapMatch = /^a=rtpmap:(\d+)\s+opus\/48000/i.exec(line);
    if (rtpmapMatch?.[1]) {
      opusPayloadType = rtpmapMatch[1];
      break;
    }
  }

  if (!opusPayloadType) return sdp;

  const fmtpPrefix = `a=fmtp:${opusPayloadType} `;
  let foundFmtp = false;

  const upsertParam = (params: Map<string, string>, key: string, value: string): void => {
    params.set(key, value);
  };

  const updated = lines.map((line) => {
    if (!line.startsWith(fmtpPrefix)) return line;
    foundFmtp = true;

    const rawParams = line.slice(fmtpPrefix.length).trim();
    const map = new Map<string, string>();
    for (const token of rawParams.split(';')) {
      const cleaned = token.trim();
      if (!cleaned) continue;
      const eq = cleaned.indexOf('=');
      if (eq > 0) {
        map.set(cleaned.slice(0, eq).trim(), cleaned.slice(eq + 1).trim());
      }
    }

    upsertParam(map, 'useinbandfec', '1');
    upsertParam(map, 'usedtx', enableDtxLowBandwidth ? '1' : '0');
    if (enableDtxLowBandwidth) {
      upsertParam(map, 'maxaveragebitrate', '28000');
    } else {
      map.delete('maxaveragebitrate');
    }

    const serialized = Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join(';');
    return `${fmtpPrefix}${serialized}`;
  });

  if (!foundFmtp) {
    const rtpmapIdx = updated.findIndex((l) => l.startsWith(`a=rtpmap:${opusPayloadType} `));
    if (rtpmapIdx !== -1) {
      const extra = enableDtxLowBandwidth
        ? 'minptime=10;useinbandfec=1;usedtx=1;maxaveragebitrate=28000'
        : 'minptime=10;useinbandfec=1;usedtx=0';
      updated.splice(rtpmapIdx + 1, 0, `${fmtpPrefix}${extra}`);
    }
  }

  return updated.join('\r\n');
}
