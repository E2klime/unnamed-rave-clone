export type VoiceInputMode = 'vad' | 'ptt';

export interface VoiceAudioProcessing {
  readonly echoCancellation: boolean;
  readonly noiseSuppression: boolean;
  readonly autoGainControl: boolean;
  readonly opusDtxLowBandwidth: boolean;
}

export interface AutoDuckingPrefs {
  readonly enabled: boolean;
  /** Target video volume floor while speech is active (0..1, default 0.35) */
  readonly duckFloor: number;
  /** Attack transition duration in ms (default 100) */
  readonly attackMs: number;
  /** Release transition duration in ms after speech stops (default 450) */
  readonly releaseMs: number;
}

export interface PeerVoiceChannelState {
  readonly peerId: string;
  readonly isInVoice: boolean;
  readonly isSpeaking: boolean;
  /** Measured input level in dBFS (-90..0) */
  readonly levelDb: number;
  /** Independent local mixer gain (0..2 corresponding to 0%..200%) */
  readonly gain: number;
  readonly locallyMuted: boolean;
  readonly remoteMuted: boolean;
}

export interface VoiceEngineState {
  readonly joined: boolean;
  readonly localMuted: boolean;
  readonly inputMode: VoiceInputMode;
  /** KeyboardEvent.code for desktop push-to-talk (e.g., 'KeyV' or 'Space') */
  readonly pttKeybind: string;
  readonly pttPressed: boolean;
  /** VAD noise-gate threshold in dBFS (-70..-10) */
  readonly vadThresholdDb: number;
  /** Live local microphone meter in dBFS (-90..0) */
  readonly localLevelDb: number;
  readonly isLocalSpeaking: boolean;
  readonly isAnyPeerSpeaking: boolean;
  /** Active smooth auto-ducking multiplier applied to video volume (0..1) */
  readonly currentDuckMultiplier: number;
  readonly processing: VoiceAudioProcessing;
  readonly ducking: AutoDuckingPrefs;
  readonly peers: Readonly<Record<string, PeerVoiceChannelState>>;
  readonly permissionError?: string;
  readonly audioContextState: AudioContextState | 'uninitialized';
}

export interface VoiceEngine {
  unlockAudioContext(): Promise<void>;
  joinVoice(startMuted?: boolean): Promise<MediaStream | null>;
  leaveVoice(): void;
  setLocalMuted(muted: boolean): void;
  setInputMode(mode: VoiceInputMode): void;
  setPttKeybind(code: string): void;
  setPttPressed(pressed: boolean): void;
  setVadThresholdDb(db: number): void;
  setAudioProcessing(patch: Partial<VoiceAudioProcessing>): Promise<void>;
  setAutoDuckingPrefs(patch: Partial<AutoDuckingPrefs>): void;
  attachRemoteVoiceStream(peerId: string, stream: MediaStream): void;
  detachRemoteVoiceStream(peerId: string): void;
  setPeerGain(peerId: string, gain: number): void;
  setPeerLocallyMuted(peerId: string, muted: boolean): void;
  setRemotePeerMutedState(peerId: string, remoteMuted: boolean): void;
  onDuckMultiplierChange(cb: (multiplier: number) => void): () => void;
  onStateChange(cb: (state: VoiceEngineState) => void): () => void;
  getLocalStream(): MediaStream | null;
  getState(): VoiceEngineState;
  destroy(): void;
}
