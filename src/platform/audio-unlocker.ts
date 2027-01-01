import type { MediaProviderInstance } from '../providers/types';
import type { VoiceEngine } from '../voice/types';

/**
 * Single-gesture audio & autoplay unlocker engineered for iOS WKWebView,
 * Android WebView (Telegram Mini App), and mobile Safari/Chrome autoplay policies.
 *
 * CRITICAL: `unlockInUserGesture()` MUST be invoked synchronously inside a
 * `pointerup` or `click` DOM event handler — never deferred behind a microtask
 * before calling `AudioContext.resume()` and `media.play()`.
 */

export interface AudioUnlockTargets {
  /** Existing AudioContext to resume (optional; a temporary/shared context is used if omitted). */
  readonly audioContext?: AudioContext | null;
  /** Optional VoiceEngine whose internal AudioContext should also be resumed. */
  readonly voiceEngine?: Pick<VoiceEngine, 'unlockAudioContext'> | null;
  /** Active media provider instance to unmute and start playback synchronously. */
  readonly mediaProvider?: MediaProviderInstance | null;
  /** Target unmuted volume in [0, 1] (defaults to current or 1). */
  readonly targetVolume?: number;
  /** Callback to snap playback to the Host clock immediately after unlock. */
  readonly onSnapToHost?: () => void | Promise<void>;
}

export interface AudioUnlockResult {
  readonly unlocked: boolean;
  readonly audioContextState: AudioContextState | 'unavailable';
  readonly silentFramePlayed: boolean;
  readonly mediaPlayAttempted: boolean;
  readonly mediaPlaySucceeded: boolean;
  readonly hostSnapTriggered: boolean;
  readonly error?: string;
}

type AudioContextCtor = new () => AudioContext;

let sharedAudioContext: AudioContext | null = null;
let unlockedFlag = false;
const unlockListeners = new Set<(unlocked: boolean) => void>();

function getAudioContextConstructor(): AudioContextCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Ensure an HTMLVideoElement carries iOS inline playback attributes so WKWebView
 * never hijacks the frame into native fullscreen on `.play()`.
 */
export function ensureInlinePlaybackAttributes(video: HTMLVideoElement): void {
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', 'true');
  video.setAttribute('x5-playsinline', 'true');
}

/**
 * Returns or lazily creates the shared Web Audio context.
 */
export function getOrCreateSharedAudioContext(): AudioContext | null {
  if (sharedAudioContext && sharedAudioContext.state !== 'closed') {
    return sharedAudioContext;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) {
    return null;
  }
  try {
    sharedAudioContext = new Ctor();
    return sharedAudioContext;
  } catch {
    return null;
  }
}

/**
 * Plays a 1-frame silent buffer through the provided AudioContext.
 * On iOS WKWebView, simply calling `resume()` is sometimes insufficient until
 * an actual AudioBufferSourceNode starts within the user gesture stack.
 */
function playOneFrameSilentBuffer(ctx: AudioContext): boolean {
  try {
    const sampleRate = ctx.sampleRate || 44100;
    const buffer = ctx.createBuffer(1, 1, sampleRate);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
    source.onended = () => {
      try {
        source.disconnect();
      } catch {
        // Already disconnected
      }
    };
    return true;
  } catch {
    return false;
  }
}

export function isAudioUnlocked(): boolean {
  return unlockedFlag;
}

export function markAudioLocked(): void {
  if (!unlockedFlag) {
    return;
  }
  unlockedFlag = false;
  for (const listener of unlockListeners) {
    listener(false);
  }
}

export function onAudioUnlockChange(cb: (unlocked: boolean) => void): () => void {
  unlockListeners.add(cb);
  return () => {
    unlockListeners.delete(cb);
  };
}

function setUnlocked(value: boolean): void {
  if (unlockedFlag === value) {
    return;
  }
  unlockedFlag = value;
  for (const listener of unlockListeners) {
    listener(value);
  }
}

/**
 * Execute all required mobile WebView unlock steps synchronously inside a user gesture:
 *   1. Resume `AudioContext` + play a 1-frame silent PCM buffer.
 *   2. Unmute and call `.play()` on the active `MediaProviderInstance` (enforcing `playsinline`).
 *   3. Trigger VoiceEngine audio unlock and Host clock snap.
 */
export async function unlockInUserGesture(
  targets: AudioUnlockTargets = {}
): Promise<AudioUnlockResult> {
  // STEP 1 (SYNCHRONOUS): Resume AudioContext + play 1-frame silent buffer
  const ctx = targets.audioContext ?? getOrCreateSharedAudioContext();
  let resumePromise: Promise<void> | null = null;
  let silentFramePlayed = false;

  if (ctx) {
    try {
      if (ctx.state === 'suspended') {
        resumePromise = ctx.resume();
      }
      silentFramePlayed = playOneFrameSilentBuffer(ctx);
    } catch {
      // Captured below via final state inspection
    }
  }

  // Trigger VoiceEngine AudioContext unlock synchronously in the same gesture call stack
  let voiceUnlockPromise: Promise<void> | null = null;
  if (targets.voiceEngine) {
    try {
      voiceUnlockPromise = targets.voiceEngine.unlockAudioContext();
    } catch {
      voiceUnlockPromise = null;
    }
  }

  // STEP 2 (SYNCHRONOUS): Unmute + play active MediaProviderInstance
  let mediaPlayAttempted = false;
  let mediaPlayPromise: Promise<void> | null = null;
  const provider = targets.mediaProvider;

  if (provider) {
    try {
      const videoEl = provider.getVideoElement?.();
      if (videoEl) {
        ensureInlinePlaybackAttributes(videoEl);
      }

      provider.setMuted(false);
      if (typeof targets.targetVolume === 'number' && Number.isFinite(targets.targetVolume)) {
        const clamped = Math.max(0, Math.min(1, targets.targetVolume));
        provider.setVolume(clamped > 0 ? clamped : 1);
      } else {
        const state = provider.getState();
        if (state.volume <= 0) {
          provider.setVolume(1);
        }
      }

      mediaPlayAttempted = true;
      mediaPlayPromise = provider.play();
    } catch {
      mediaPlayPromise = null;
    }
  }

  // STEP 3: Await initiated unlock promises and snap to host clock
  let errorMessage: string | undefined;

  if (resumePromise) {
    try {
      await resumePromise;
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'Failed to resume AudioContext';
    }
  }

  if (voiceUnlockPromise) {
    try {
      await voiceUnlockPromise;
    } catch {
      // Voice unlock errors are surfaced through VoiceEngine state
    }
  }

  let mediaPlaySucceeded = false;
  if (mediaPlayPromise) {
    try {
      await mediaPlayPromise;
      mediaPlaySucceeded = true;
    } catch (err) {
      mediaPlaySucceeded = false;
      errorMessage = err instanceof Error ? err.message : 'Media playback blocked';
    }
  } else if (!mediaPlayAttempted) {
    mediaPlaySucceeded = true;
  }

  let hostSnapTriggered = false;
  if (targets.onSnapToHost) {
    try {
      await targets.onSnapToHost();
      hostSnapTriggered = true;
    } catch (err) {
      if (!errorMessage) {
        errorMessage = err instanceof Error ? err.message : 'Host clock snap failed';
      }
    }
  }

  const finalAudioState: AudioContextState | 'unavailable' = ctx ? ctx.state : 'unavailable';
  const audioOk = finalAudioState === 'running' || finalAudioState === 'unavailable';
  const unlocked = audioOk && mediaPlaySucceeded;

  if (unlocked) {
    setUnlocked(true);
  }

  return {
    unlocked,
    audioContextState: finalAudioState,
    silentFramePlayed,
    mediaPlayAttempted,
    mediaPlaySucceeded,
    hostSnapTriggered,
    error: errorMessage,
  };
}
