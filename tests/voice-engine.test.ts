// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { VadMonitor, applyOpusVoiceSdpParams } from '../src/voice/vad';
import { AutoDucker, DEFAULT_AUTO_DUCKING_PREFS } from '../src/voice/auto-ducker';
import { PttController } from '../src/voice/ptt';

describe('applyOpusVoiceSdpParams', () => {
  const sampleSdp = [
    'v=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 0',
    'a=rtpmap:111 opus/48000/2',
    'a=fmtp:111 minptime=10;stereo=0',
    'a=rtpmap:0 PCMU/8000',
  ].join('\r\n');

  it('injects useinbandfec=1, usedtx=1, and maxaveragebitrate=28000 when DTX low-bandwidth is enabled', () => {
    const out = applyOpusVoiceSdpParams(sampleSdp, true);
    const fmtpLine = out.split('\r\n').find((l) => l.startsWith('a=fmtp:111 '));
    expect(fmtpLine).toBeDefined();
    expect(fmtpLine).toContain('useinbandfec=1');
    expect(fmtpLine).toContain('usedtx=1');
    expect(fmtpLine).toContain('maxaveragebitrate=28000');
  });

  it('sets usedtx=0 and removes maxaveragebitrate while keeping useinbandfec=1 when DTX is disabled', () => {
    const withDtx = applyOpusVoiceSdpParams(sampleSdp, true);
    const withoutDtx = applyOpusVoiceSdpParams(withDtx, false);
    const fmtpLine = withoutDtx.split('\r\n').find((l) => l.startsWith('a=fmtp:111 '));
    expect(fmtpLine).toContain('useinbandfec=1');
    expect(fmtpLine).toContain('usedtx=0');
    expect(fmtpLine).not.toContain('maxaveragebitrate=');
  });

  it('inserts an a=fmtp line when opus rtpmap exists without a preexisting fmtp line', () => {
    const noFmtpSdp = [
      'v=0',
      'm=audio 9 UDP/TLS/RTP/SAVPF 111',
      'a=rtpmap:111 opus/48000/2',
    ].join('\r\n');
    const out = applyOpusVoiceSdpParams(noFmtpSdp, true);
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1;usedtx=1;maxaveragebitrate=28000');
  });

  it('leaves non-opus SDPs untouched', () => {
    const pcmuOnly = 'v=0\r\nm=audio 9 RTP/AVP 0\r\na=rtpmap:0 PCMU/8000';
    expect(applyOpusVoiceSdpParams(pcmuOnly, true)).toBe(pcmuOnly);
  });
});

describe('VadMonitor (threshold, hysteresis, hold timing)', () => {
  function createMockAudioContext(getAmplitude: () => number): AudioContext {
    const analyser = {
      fftSize: 512,
      smoothingTimeConstant: 0.2,
      getFloatTimeDomainData(buf: Float32Array) {
        buf.fill(getAmplitude());
      },
    } as unknown as AnalyserNode;

    return {
      createAnalyser: () => analyser,
    } as unknown as AudioContext;
  }

  it('opens gate above threshold, stays open within hysteresis band, and closes only after holdMs elapses', () => {
    let amp = 0; // silence (-90 dBFS)
    const ctx = createMockAudioContext(() => amp);
    const vad = new VadMonitor(ctx, {
      thresholdDb: -40,
      hysteresisDb: 4, // keep-open threshold = -44 dBFS
      holdMs: 250,
      meterSmoothing: 0,
    });

    // Silence -> not speaking
    expect(vad.sample(1000).isSpeaking).toBe(false);

    // -30 dBFS (amp ~ 0.03162) >= -40 dBFS -> opens gate
    amp = Math.pow(10, -30 / 20);
    const r1 = vad.sample(1100);
    expect(r1.isSpeaking).toBe(true);
    expect(r1.levelDb).toBeCloseTo(-30, 0);

    // Drop to -42 dBFS (between -44 and -40): within hysteresis band -> stays open & refreshes timer
    amp = Math.pow(10, -42 / 20);
    expect(vad.sample(1500).isSpeaking).toBe(true);

    // Drop to silence (-90 dBFS) at t=1600 -> still held open until 1500 + 250 = 1750
    amp = 0;
    expect(vad.sample(1600).isSpeaking).toBe(true);
    expect(vad.sample(1749).isSpeaking).toBe(true);

    // At t=1750 (250ms after last above keepOpenThreshold) -> closes gate
    expect(vad.sample(1750).isSpeaking).toBe(false);
  });

  it('clamps thresholdDb to [-70, -10]', () => {
    const ctx = createMockAudioContext(() => 0);
    const vad = new VadMonitor(ctx);
    vad.setThresholdDb(-120);
    expect(vad.getThresholdDb()).toBe(-70);
    vad.setThresholdDb(5);
    expect(vad.getThresholdDb()).toBe(-10);
  });
});

describe('AutoDucker (attack 100ms, floor 35%, release 450ms)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('ducks smoothly to 0.35 over 100 ms attack and releases back to 1.0 after 120 ms hold + 450 ms release', () => {
    expect(DEFAULT_AUTO_DUCKING_PREFS).toEqual({
      enabled: true,
      duckFloor: 0.35,
      attackMs: 100,
      releaseMs: 450,
    });

    const ducker = new AutoDucker();
    const observed: number[] = [];
    ducker.onMultiplierChange((m) => observed.push(m));

    // Attach mock GainNode to verify audio-thread scheduling
    const setTargetAtTime = vi.fn();
    const mockGainNode = {
      context: { currentTime: 1.0 },
      gain: { setTargetAtTime },
    } as unknown as GainNode;
    ducker.attachGainNode(mockGainNode);

    ducker.setSpeechActive(true);
    // Advance past 100 ms attack
    vi.advanceTimersByTime(150);
    expect(ducker.getCurrentMultiplier()).toBeCloseTo(0.35, 2);
    expect(observed.some((v) => v < 1 && v > 0.35)).toBe(true);

    // Speech ends -> 120 ms hold before release starts
    ducker.setSpeechActive(false);
    vi.advanceTimersByTime(100);
    expect(ducker.getCurrentMultiplier()).toBeCloseTo(0.35, 2);

    // Advance through release (remaining 20ms hold + 450ms release + buffer)
    vi.advanceTimersByTime(520);
    expect(ducker.getCurrentMultiplier()).toBeCloseTo(1.0, 2);
    expect(setTargetAtTime).toHaveBeenCalled();

    ducker.destroy();
  });

  it('immediately releases to 1.0 when disabled during active speech', () => {
    const ducker = new AutoDucker();
    ducker.setSpeechActive(true);
    vi.advanceTimersByTime(150);
    expect(ducker.getCurrentMultiplier()).toBeCloseTo(0.35, 2);

    ducker.updatePrefs({ enabled: false });
    vi.advanceTimersByTime(500);
    expect(ducker.getCurrentMultiplier()).toBeCloseTo(1.0, 2);

    ducker.destroy();
  });
});

describe('PttController (editable-input ignore & blur release safety)', () => {
  it('triggers PTT on configured keybind, ignores INPUT/TEXTAREA/contentEditable targets, and releases on window blur', () => {
    const changes: boolean[] = [];
    const ptt = new PttController('KeyV', (pressed) => changes.push(pressed));
    ptt.setEnabled(true);

    // 1. Keydown on editable INPUT must be ignored
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', bubbles: true }));
    expect(ptt.isPressed()).toBe(false);
    expect(changes).toEqual([]);

    // 2. Keydown on TEXTAREA must be ignored
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', bubbles: true }));
    expect(ptt.isPressed()).toBe(false);

    // 3. Keydown on contentEditable child must be ignored
    const editableParent = document.createElement('div');
    editableParent.setAttribute('contenteditable', 'true');
    const editableChild = document.createElement('span');
    editableParent.appendChild(editableChild);
    document.body.appendChild(editableParent);
    editableChild.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', bubbles: true }));
    expect(ptt.isPressed()).toBe(false);

    // 4. Keydown with modifier (Ctrl+V) must be ignored
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', ctrlKey: true, bubbles: true }));
    expect(ptt.isPressed()).toBe(false);

    // 5. Normal keydown on document.body activates PTT
    document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyV', bubbles: true }));
    expect(ptt.isPressed()).toBe(true);
    expect(changes).toEqual([true]);

    // 6. Window blur must force-release PTT so mic never gets stuck open
    window.dispatchEvent(new Event('blur'));
    expect(ptt.isPressed()).toBe(false);
    expect(changes).toEqual([true, false]);

    // 7. Manual press + blur also releases safely
    ptt.setManualPressed(true);
    expect(ptt.isPressed()).toBe(true);
    window.dispatchEvent(new Event('blur'));
    expect(ptt.isPressed()).toBe(false);

    ptt.destroy();
    input.remove();
    textarea.remove();
    editableParent.remove();
  });
});
