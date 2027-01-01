/**
 * Per-participant Web Audio API mixer (0%–200% gain + local mute + real dBFS remote level metering).
 * Includes a hidden muted `<audio muted playsInline>` sink pump per remote WebRTC stream
 * to prevent the Chromium Web Audio silence bug on remote MediaStreamAudioSourceNodes.
 */
import type { PeerVoiceChannelState } from './types';
import { MIN_DBFS, VadMonitor } from './vad';

interface MixerPeerChannel {
  peerId: string;
  stream: MediaStream;
  /** Hidden muted `<audio>` element pumping Chromium's WebRTC audio decoder. */
  sinkPumpEl: HTMLAudioElement | null;
  sourceNode: MediaStreamAudioSourceNode;
  gainNode: GainNode;
  vadMonitor: VadMonitor;
  gain: number;
  locallyMuted: boolean;
  remoteMuted: boolean;
  levelDb: number;
  isSpeaking: boolean;
}

interface StoredPeerPrefs {
  gain: number;
  locallyMuted: boolean;
  remoteMuted: boolean;
}

export interface MixerSampleResult {
  readonly peers: Readonly<Record<string, PeerVoiceChannelState>>;
  readonly isAnyPeerSpeaking: boolean;
  readonly changed: boolean;
}

export class VoicePeerMixer {
  private audioCtx: AudioContext | null = null;
  private readonly channels = new Map<string, MixerPeerChannel>();
  private readonly storedPrefs = new Map<string, StoredPeerPrefs>();
  private sinkContainer: HTMLElement | null = null;
  private destroyed = false;

  setAudioContext(ctx: AudioContext): void {
    this.audioCtx = ctx;
  }

  private ensureSinkContainer(): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    if (this.sinkContainer && this.sinkContainer.isConnected) {
      return this.sinkContainer;
    }
    const el = document.createElement('div');
    el.setAttribute('data-kadr-voice-sinks', 'true');
    el.style.position = 'fixed';
    el.style.width = '0';
    el.style.height = '0';
    el.style.overflow = 'hidden';
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    el.setAttribute('aria-hidden', 'true');
    document.body?.appendChild(el);
    this.sinkContainer = el;
    return el;
  }

  private createChromiumSinkPump(stream: MediaStream): HTMLAudioElement | null {
    if (typeof document === 'undefined') return null;
    const audio = document.createElement('audio');
    audio.muted = true;
    audio.volume = 0;
    audio.autoplay = true;
    audio.setAttribute('playsinline', '');
    audio.setAttribute('webkit-playsinline', '');
    audio.srcObject = stream;
    this.ensureSinkContainer()?.appendChild(audio);
    audio.play().catch(() => {
      // Will resume on unlockAudioContext() user gesture if autoplay was initially blocked
    });
    return audio;
  }

  resumeSinkPumps(): void {
    for (const channel of this.channels.values()) {
      if (channel.sinkPumpEl && channel.sinkPumpEl.paused) {
        channel.sinkPumpEl.play().catch(() => {});
      }
    }
  }

  attachPeer(peerId: string, stream: MediaStream, ctx: AudioContext): void {
    if (this.destroyed) return;
    this.audioCtx = ctx;

    // Detach existing channel if replacing stream
    if (this.channels.has(peerId)) {
      this.detachPeer(peerId);
    }

    const prefs = this.storedPrefs.get(peerId) ?? {
      gain: 1,
      locallyMuted: false,
      remoteMuted: false,
    };

    const sinkPumpEl = this.createChromiumSinkPump(stream);
    const sourceNode = ctx.createMediaStreamSource(stream);
    const gainNode = ctx.createGain();
    const vadMonitor = new VadMonitor(ctx, {
      thresholdDb: -48,
      hysteresisDb: 3,
      holdMs: 240,
      meterSmoothing: 0.35,
    });

    const effectiveGain = prefs.locallyMuted ? 0 : prefs.gain;
    gainNode.gain.setValueAtTime(effectiveGain, ctx.currentTime);

    sourceNode.connect(gainNode);
    gainNode.connect(ctx.destination);
    sourceNode.connect(vadMonitor.node);

    this.channels.set(peerId, {
      peerId,
      stream,
      sinkPumpEl,
      sourceNode,
      gainNode,
      vadMonitor,
      gain: prefs.gain,
      locallyMuted: prefs.locallyMuted,
      remoteMuted: prefs.remoteMuted,
      levelDb: MIN_DBFS,
      isSpeaking: false,
    });
  }

  detachPeer(peerId: string): void {
    const channel = this.channels.get(peerId);
    if (!channel) return;

    this.storedPrefs.set(peerId, {
      gain: channel.gain,
      locallyMuted: channel.locallyMuted,
      remoteMuted: channel.remoteMuted,
    });

    try {
      channel.sourceNode.disconnect();
      channel.gainNode.disconnect();
    } catch {
      // Ignore already-disconnected nodes
    }

    if (channel.sinkPumpEl) {
      channel.sinkPumpEl.pause();
      channel.sinkPumpEl.srcObject = null;
      channel.sinkPumpEl.remove();
    }

    this.channels.delete(peerId);
  }

  setPeerGain(peerId: string, gain: number): void {
    const clamped = Math.max(0, Math.min(2, Number.isFinite(gain) ? gain : 1));
    const channel = this.channels.get(peerId);
    if (channel) {
      channel.gain = clamped;
      this.applyChannelGain(channel);
    }
    const existing = this.storedPrefs.get(peerId) ?? {
      gain: 1,
      locallyMuted: false,
      remoteMuted: false,
    };
    this.storedPrefs.set(peerId, { ...existing, gain: clamped });
  }

  setPeerLocallyMuted(peerId: string, muted: boolean): void {
    const channel = this.channels.get(peerId);
    if (channel) {
      channel.locallyMuted = muted;
      this.applyChannelGain(channel);
    }
    const existing = this.storedPrefs.get(peerId) ?? {
      gain: 1,
      locallyMuted: false,
      remoteMuted: false,
    };
    this.storedPrefs.set(peerId, { ...existing, locallyMuted: muted });
  }

  setRemotePeerMutedState(peerId: string, remoteMuted: boolean): void {
    const channel = this.channels.get(peerId);
    if (channel) {
      channel.remoteMuted = remoteMuted;
      if (remoteMuted) {
        channel.isSpeaking = false;
        channel.levelDb = MIN_DBFS;
      }
    }
    const existing = this.storedPrefs.get(peerId) ?? {
      gain: 1,
      locallyMuted: false,
      remoteMuted: false,
    };
    this.storedPrefs.set(peerId, { ...existing, remoteMuted });
  }

  private applyChannelGain(channel: MixerPeerChannel): void {
    const target = channel.locallyMuted ? 0 : channel.gain;
    const now = this.audioCtx?.currentTime ?? 0;
    try {
      channel.gainNode.gain.setTargetAtTime(target, now, 0.015);
    } catch {
      channel.gainNode.gain.value = target;
    }
  }

  sampleLevels(nowMs: number): MixerSampleResult {
    const peers: Record<string, PeerVoiceChannelState> = {};
    let isAnyPeerSpeaking = false;
    let changed = false;

    for (const channel of this.channels.values()) {
      const prevDb = channel.levelDb;
      const prevSpeaking = channel.isSpeaking;

      if (channel.remoteMuted) {
        channel.levelDb = MIN_DBFS;
        channel.isSpeaking = false;
      } else {
        const reading = channel.vadMonitor.sample(nowMs);
        channel.levelDb = reading.levelDb;
        channel.isSpeaking = reading.isSpeaking;
      }

      if (channel.isSpeaking && !channel.locallyMuted) {
        isAnyPeerSpeaking = true;
      }

      if (Math.abs(channel.levelDb - prevDb) >= 0.8 || channel.isSpeaking !== prevSpeaking) {
        changed = true;
      }

      peers[channel.peerId] = {
        peerId: channel.peerId,
        isInVoice: true,
        isSpeaking: channel.isSpeaking,
        levelDb: channel.levelDb,
        gain: channel.gain,
        locallyMuted: channel.locallyMuted,
        remoteMuted: channel.remoteMuted,
      };
    }

    return { peers, isAnyPeerSpeaking, changed };
  }

  getPeersSnapshot(): Readonly<Record<string, PeerVoiceChannelState>> {
    const peers: Record<string, PeerVoiceChannelState> = {};
    for (const channel of this.channels.values()) {
      peers[channel.peerId] = {
        peerId: channel.peerId,
        isInVoice: true,
        isSpeaking: channel.isSpeaking,
        levelDb: channel.levelDb,
        gain: channel.gain,
        locallyMuted: channel.locallyMuted,
        remoteMuted: channel.remoteMuted,
      };
    }
    return peers;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (const peerId of Array.from(this.channels.keys())) {
      this.detachPeer(peerId);
    }
    if (this.sinkContainer) {
      this.sinkContainer.remove();
      this.sinkContainer = null;
    }
    this.storedPrefs.clear();
  }
}
