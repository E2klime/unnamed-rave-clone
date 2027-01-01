/**
 * Opt-in WebRTC Opus Voice Engine:
 * - Joins muted by default
 * - Real AnalyserNode dBFS level meter & VAD noise-gate with smooth hold/ramp
 * - Desktop & Mobile/TMA Push-to-Talk controller
 * - Audio processing toggles (echoCancellation, noiseSuppression, autoGainControl, Opus DTX/FEC)
 * - Per-participant 0%–200% Web Audio GainNode mixer with Chromium muted `<audio>` sink pump
 * - Smart Auto-Ducking (35% default floor, 100 ms attack, 450 ms release)
 */
import { AutoDucker, DEFAULT_AUTO_DUCKING_PREFS } from './auto-ducker';
import { VoicePeerMixer } from './mixer';
import { PttController } from './ptt';
import type {
  AutoDuckingPrefs,
  VoiceAudioProcessing,
  VoiceEngine,
  VoiceEngineState,
  VoiceInputMode,
} from './types';
import { MIN_DBFS, VadMonitor } from './vad';

export interface VoiceEngineOptions {
  readonly initialInputMode?: VoiceInputMode;
  readonly initialPttKeybind?: string;
  readonly initialVadThresholdDb?: number;
  readonly initialProcessing?: Partial<VoiceAudioProcessing>;
  readonly initialDucking?: Partial<AutoDuckingPrefs>;
}

const DEFAULT_PROCESSING: VoiceAudioProcessing = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  opusDtxLowBandwidth: false,
};

function createAudioContextSafe(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  return new Ctor();
}

export function createVoiceEngine(options: VoiceEngineOptions = {}): VoiceEngine {
  let audioCtx: AudioContext | null = null;
  let rawMicStream: MediaStream | null = null;
  let micSourceNode: MediaStreamAudioSourceNode | null = null;
  let localVad: VadMonitor | null = null;
  let localGateGain: GainNode | null = null;
  let outboundDest: MediaStreamAudioDestinationNode | null = null;
  let meterInterval: number | null = null;
  let joinPromise: Promise<MediaStream | null> | null = null;
  let joinGeneration = 0;
  let destroyed = false;

  const mixer = new VoicePeerMixer();
  const autoDucker = new AutoDucker({
    ...DEFAULT_AUTO_DUCKING_PREFS,
    ...(options.initialDucking ?? {}),
  });

  const stateListeners = new Set<(state: VoiceEngineState) => void>();
  const duckListeners = new Set<(multiplier: number) => void>();

  let state: VoiceEngineState = {
    joined: false,
    localMuted: true,
    inputMode: options.initialInputMode ?? 'vad',
    pttKeybind: options.initialPttKeybind ?? 'KeyV',
    pttPressed: false,
    vadThresholdDb: options.initialVadThresholdDb ?? -45,
    localLevelDb: MIN_DBFS,
    isLocalSpeaking: false,
    isAnyPeerSpeaking: false,
    currentDuckMultiplier: 1,
    processing: {
      ...DEFAULT_PROCESSING,
      ...(options.initialProcessing ?? {}),
    },
    ducking: autoDucker.getPrefs(),
    peers: {},
    permissionError: undefined,
    audioContextState: 'uninitialized',
  };

  const emitState = (): void => {
    for (const listener of stateListeners) {
      listener(state);
    }
  };

  const updateState = (patch: Partial<VoiceEngineState>): void => {
    state = { ...state, ...patch };
    emitState();
  };

  const ensureAudioContext = (): AudioContext | null => {
    if (destroyed) return null;
    if (!audioCtx) {
      audioCtx = createAudioContextSafe();
      if (audioCtx) {
        mixer.setAudioContext(audioCtx);
        audioCtx.addEventListener('statechange', () => {
          if (!destroyed && audioCtx) {
            updateState({ audioContextState: audioCtx.state });
          }
        });
        updateState({ audioContextState: audioCtx.state });
      }
    }
    return audioCtx;
  };

  const applyLocalTransmissionGate = (isOpen: boolean): void => {
    const canTransmit = state.joined && !state.localMuted && isOpen;
    if (localGateGain && audioCtx) {
      const target = canTransmit ? 1 : 0;
      const timeConstant = canTransmit ? 0.01 : 0.035;
      try {
        localGateGain.gain.setTargetAtTime(target, audioCtx.currentTime, timeConstant);
      } catch {
        localGateGain.gain.value = target;
      }
    }
    if (outboundDest) {
      for (const track of outboundDest.stream.getAudioTracks()) {
        track.enabled = state.joined && !state.localMuted;
      }
    }
  };

  const ptt = new PttController(state.pttKeybind, (pressed) => {
    if (destroyed) return;
    const isLocalSpeaking = state.joined && !state.localMuted && state.inputMode === 'ptt' && pressed;
    updateState({
      pttPressed: pressed,
      isLocalSpeaking: state.inputMode === 'ptt' ? isLocalSpeaking : state.isLocalSpeaking,
    });
    if (state.inputMode === 'ptt') {
      applyLocalTransmissionGate(pressed);
      autoDucker.setSpeechActive(isLocalSpeaking || state.isAnyPeerSpeaking);
    }
  });
  ptt.setEnabled(state.inputMode === 'ptt');

  const unsubDuck = autoDucker.onMultiplierChange((multiplier) => {
    if (destroyed) return;
    if (multiplier !== state.currentDuckMultiplier) {
      state = { ...state, currentDuckMultiplier: multiplier };
      emitState();
    }
    for (const cb of duckListeners) {
      cb(multiplier);
    }
  });

  const ensureMeterLoop = (): void => {
    if (meterInterval !== null) return;
    meterInterval = globalThis.setInterval(() => {
      if (destroyed) return;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();

      let localLevelDb = MIN_DBFS;
      let isLocalSpeaking = false;

      if (state.joined && localVad) {
        const reading = localVad.sample(now);
        localLevelDb = state.localMuted ? MIN_DBFS : reading.levelDb;
        if (!state.localMuted) {
          if (state.inputMode === 'ptt') {
            isLocalSpeaking = state.pttPressed;
            applyLocalTransmissionGate(state.pttPressed);
          } else {
            isLocalSpeaking = reading.isSpeaking;
            applyLocalTransmissionGate(reading.isSpeaking);
          }
        } else {
          applyLocalTransmissionGate(false);
        }
      }

      const remote = mixer.sampleLevels(now);
      const anySpeech = isLocalSpeaking || remote.isAnyPeerSpeaking;
      autoDucker.setSpeechActive(anySpeech);

      const localChanged =
        Math.abs(localLevelDb - state.localLevelDb) >= 0.8 ||
        isLocalSpeaking !== state.isLocalSpeaking;
      const remoteChanged =
        remote.changed || remote.isAnyPeerSpeaking !== state.isAnyPeerSpeaking;

      if (localChanged || remoteChanged) {
        updateState({
          localLevelDb,
          isLocalSpeaking,
          isAnyPeerSpeaking: remote.isAnyPeerSpeaking,
          peers: remote.peers,
        });
      }
    }, 50) as unknown as number;
  };

  const stopMeterLoopIfIdle = (): void => {
    if (meterInterval === null) return;
    const hasPeers = Object.keys(mixer.getPeersSnapshot()).length > 0;
    if (!state.joined && !hasPeers) {
      globalThis.clearInterval(meterInterval);
      meterInterval = null;
    }
  };

  const teardownLocalMicGraph = (): void => {
    try {
      micSourceNode?.disconnect();
      localGateGain?.disconnect();
    } catch {
      // Ignore already-disconnected nodes
    }
    micSourceNode = null;
    localVad = null;
    localGateGain = null;
    outboundDest = null;

    if (rawMicStream) {
      for (const track of rawMicStream.getTracks()) {
        track.stop();
      }
      rawMicStream = null;
    }
  };

  return {
    async unlockAudioContext(): Promise<void> {
      const ctx = ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      mixer.resumeSinkPumps();
      if (ctx) {
        updateState({ audioContextState: ctx.state });
      }
    },

    async joinVoice(startMuted = true): Promise<MediaStream | null> {
      if (destroyed) return null;
      if (state.joined && outboundDest) {
        return outboundDest.stream;
      }
      if (joinPromise) {
        return joinPromise;
      }

      const myGeneration = ++joinGeneration;

      const pending = (async (): Promise<MediaStream | null> => {
        if (!navigator.mediaDevices?.getUserMedia) {
          const msg = 'Microphone capture (getUserMedia) is unavailable in this environment.';
          updateState({ permissionError: msg });
          return null;
        }

        const ctx = ensureAudioContext();
        if (!ctx) {
          const msg = 'Web Audio API (AudioContext) is unavailable in this browser.';
          updateState({ permissionError: msg });
          return null;
        }
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }

        if (destroyed || joinGeneration !== myGeneration) {
          return null;
        }

        try {
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: state.processing.echoCancellation,
              noiseSuppression: state.processing.noiseSuppression,
              autoGainControl: state.processing.autoGainControl,
            },
            video: false,
          });

          if (destroyed || joinGeneration !== myGeneration) {
            for (const track of micStream.getTracks()) track.stop();
            return null;
          }

          rawMicStream = micStream;
          micSourceNode = ctx.createMediaStreamSource(micStream);
          localVad = new VadMonitor(ctx, {
            thresholdDb: state.vadThresholdDb,
            hysteresisDb: 3,
            holdMs: 260,
            meterSmoothing: 0.35,
          });
          localGateGain = ctx.createGain();
          localGateGain.gain.setValueAtTime(startMuted ? 0 : 1, ctx.currentTime);
          outboundDest = ctx.createMediaStreamDestination();

          micSourceNode.connect(localVad.node);
          micSourceNode.connect(localGateGain);
          localGateGain.connect(outboundDest);

          for (const track of outboundDest.stream.getAudioTracks()) {
            track.enabled = !startMuted;
          }

          updateState({
            joined: true,
            localMuted: startMuted,
            permissionError: undefined,
            audioContextState: ctx.state,
          });

          applyLocalTransmissionGate(!startMuted && state.inputMode === 'vad');
          ensureMeterLoop();
          return outboundDest.stream;
        } catch (err) {
          if (destroyed || joinGeneration !== myGeneration) {
            return null;
          }
          const msg =
            err instanceof Error ? err.message : 'Microphone permission was denied by the user.';
          updateState({
            joined: false,
            permissionError: msg,
          });
          return null;
        }
      })().finally(() => {
        if (joinPromise === pending) {
          joinPromise = null;
        }
      });

      joinPromise = pending;
      return pending;
    },

    leaveVoice(): void {
      joinGeneration += 1;
      joinPromise = null;
      teardownLocalMicGraph();
      updateState({
        joined: false,
        localMuted: true,
        pttPressed: false,
        localLevelDb: MIN_DBFS,
        isLocalSpeaking: false,
      });
      autoDucker.setSpeechActive(state.isAnyPeerSpeaking);
      stopMeterLoopIfIdle();
    },

    setLocalMuted(muted: boolean): void {
      const nextSpeaking = muted ? false : state.isLocalSpeaking;
      updateState({
        localMuted: muted,
        isLocalSpeaking: nextSpeaking,
        localLevelDb: muted ? MIN_DBFS : state.localLevelDb,
      });
      applyLocalTransmissionGate(!muted && (state.inputMode === 'ptt' ? state.pttPressed : nextSpeaking));
      autoDucker.setSpeechActive(nextSpeaking || state.isAnyPeerSpeaking);
    },

    setInputMode(mode: VoiceInputMode): void {
      ptt.setEnabled(mode === 'ptt');
      updateState({
        inputMode: mode,
        pttPressed: mode === 'ptt' ? ptt.isPressed() : false,
      });
    },

    setPttKeybind(code: string): void {
      ptt.setKeybind(code);
      updateState({ pttKeybind: ptt.getKeybind() });
    },

    setPttPressed(pressed: boolean): void {
      ptt.setManualPressed(pressed);
    },

    setVadThresholdDb(db: number): void {
      const clamped = Math.max(-70, Math.min(-10, db));
      localVad?.setThresholdDb(clamped);
      updateState({ vadThresholdDb: clamped });
    },

    async setAudioProcessing(patch: Partial<VoiceAudioProcessing>): Promise<void> {
      const next: VoiceAudioProcessing = {
        ...state.processing,
        ...patch,
      };
      updateState({ processing: next });

      if (rawMicStream) {
        const [audioTrack] = rawMicStream.getAudioTracks();
        if (audioTrack && typeof audioTrack.applyConstraints === 'function') {
          await audioTrack
            .applyConstraints({
              echoCancellation: next.echoCancellation,
              noiseSuppression: next.noiseSuppression,
              autoGainControl: next.autoGainControl,
            })
            .catch(() => {});
        }
      }
    },

    setAutoDuckingPrefs(patch: Partial<AutoDuckingPrefs>): void {
      const updated = autoDucker.updatePrefs(patch);
      updateState({
        ducking: updated,
        currentDuckMultiplier: autoDucker.getCurrentMultiplier(),
      });
    },

    attachRemoteVoiceStream(peerId: string, stream: MediaStream): void {
      if (destroyed) return;
      const ctx = ensureAudioContext();
      if (!ctx) return;
      mixer.attachPeer(peerId, stream, ctx);
      updateState({ peers: mixer.getPeersSnapshot() });
      ensureMeterLoop();
    },

    detachRemoteVoiceStream(peerId: string): void {
      mixer.detachPeer(peerId);
      const peers = mixer.getPeersSnapshot();
      const anySpeaking = Object.values(peers).some((p) => p.isSpeaking && !p.locallyMuted);
      updateState({
        peers,
        isAnyPeerSpeaking: anySpeaking,
      });
      autoDucker.setSpeechActive(state.isLocalSpeaking || anySpeaking);
      stopMeterLoopIfIdle();
    },

    setPeerGain(peerId: string, gain: number): void {
      mixer.setPeerGain(peerId, gain);
      updateState({ peers: mixer.getPeersSnapshot() });
    },

    setPeerLocallyMuted(peerId: string, muted: boolean): void {
      mixer.setPeerLocallyMuted(peerId, muted);
      updateState({ peers: mixer.getPeersSnapshot() });
    },

    setRemotePeerMutedState(peerId: string, remoteMuted: boolean): void {
      mixer.setRemotePeerMutedState(peerId, remoteMuted);
      updateState({ peers: mixer.getPeersSnapshot() });
    },

    onDuckMultiplierChange(cb: (multiplier: number) => void): () => void {
      duckListeners.add(cb);
      return () => {
        duckListeners.delete(cb);
      };
    },

    onStateChange(cb: (nextState: VoiceEngineState) => void): () => void {
      stateListeners.add(cb);
      return () => {
        stateListeners.delete(cb);
      };
    },

    getLocalStream(): MediaStream | null {
      return outboundDest?.stream ?? rawMicStream;
    },

    getState(): VoiceEngineState {
      return state;
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      joinGeneration += 1;
      joinPromise = null;
      if (meterInterval !== null) {
        globalThis.clearInterval(meterInterval);
        meterInterval = null;
      }
      unsubDuck();
      ptt.destroy();
      autoDucker.destroy();
      mixer.destroy();
      teardownLocalMicGraph();
      if (audioCtx) {
        audioCtx.close().catch(() => {});
        audioCtx = null;
      }
      stateListeners.clear();
      duckListeners.clear();
    },
  };
}
