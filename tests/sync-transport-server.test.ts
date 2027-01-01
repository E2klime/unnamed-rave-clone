import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519';

import {
  deriveRoomKeys,
  encryptPayload,
  decryptPayload,
  bytesToHex,
  bytesToBase64Url,
  base64UrlToBytes,
  deriveTrackerInfoHashHex,
  isEncryptedPayload,
} from '../src/transport/crypto';
import {
  computeCristianSample,
  computeMedian,
  CristianClockEstimator,
} from '../src/sync/cristian';
import {
  PllSyncEngine,
  PLL_PRESETS,
  INITIAL_HARD_SEEK_COOLDOWN_MS,
  MAX_HARD_SEEK_COOLDOWN_MS,
  computeSlowestLiveLatencySeconds,
  projectTargetPositionSeconds,
} from '../src/sync/pll';
import {
  createInitialSnapshot,
  createDefaultGovernance,
  canonicalActionBytes,
  verifySignedAction,
  applyRoomAction,
  canPerformAction,
  evaluateBufferingWait,
  upsertParticipant,
  markParticipantDisconnected,
  addPendingKnock,
  isPeerBanned,
  mergeSnapshots,
  getCurrentTrackVoteSkipPeerIds,
} from '../src/sync/state-machine';
import {
  HostFailoverWatchdog,
  HOST_HEARTBEAT_TIMEOUT_MS,
  FAILOVER_RANK_STAGGER_MS,
  rankHostCandidates,
  selectNextHost,
} from '../src/sync/failover';
import { createRoomSessionController } from '../src/sync/room-coordinator';
import {
  parseIrcLine,
  parseTwitchPrivmsg,
  unescapeIrcTagValue,
  normalizeTwitchChannel,
} from '../src/transport/twitch-irc';
import {
  generateNostrKeypair,
  createSignedNostrEvent,
  verifyNostrEvent,
  computeNostrEventId,
  NOSTR_KIND_EPHEMERAL,
  NOSTR_KIND_PERSISTENT,
} from '../src/transport/nostr-e2ee';
import {
  signTelegramInitData,
  verifyTelegramInitData,
} from '../server/telegram-auth';
import {
  createSignalingCore,
  type SignalSocketLike,
} from '../server/signaling-core';
import type {
  ClockSyncEstimate,
  ParticipantState,
  PlaybackReference,
  ReplicatedRoomSnapshot,
  RoomActionPayload,
  SignedRoomAction,
} from '../src/sync/types';
import type { ParsedMediaRef } from '../src/providers/types';
import type { PeerIdentity, PlatformBridge } from '../src/platform/types';
import type {
  NetworkUserConfig,
  TransportBus,
  TransportEnvelope,
  TransportHealthSummary,
} from '../src/transport/types';
import type { ServerSignalMessage } from '../server/types';

// ---------------------------------------------------------------------------
// Test Helpers
// ---------------------------------------------------------------------------

interface Ed25519Actor {
  readonly peerId: string;
  readonly secretKey: Uint8Array;
  readonly publicKeyHex: string;
  readonly displayName: string;
  readonly telegramUserId?: number;
}

function createActor(
  peerId: string,
  displayName: string,
  telegramUserId?: number
): Ed25519Actor {
  const secretKey = ed25519.utils.randomPrivateKey();
  const publicKey = ed25519.getPublicKey(secretKey);
  return {
    peerId,
    secretKey,
    publicKeyHex: bytesToHex(publicKey),
    displayName,
    telegramUserId,
  };
}

function makeParticipant(
  actor: Ed25519Actor,
  role: ParticipantState['role'],
  joinedAtMs: number,
  overrides: Partial<ParticipantState> = {}
): ParticipantState {
  return {
    peerId: actor.peerId,
    publicKeyHex: actor.publicKeyHex,
    displayName: actor.displayName,
    avatarHue: 210,
    telegramUserId: actor.telegramUserId,
    isVerifiedTelegram: actor.telegramUserId !== undefined,
    role,
    joinedAtMs,
    lastSeenAtMs: joinedAtMs,
    isConnected: true,
    isBuffering: false,
    driftMs: 0,
    isSpeaking: false,
    isVoiceMuted: true,
    isInVoice: false,
    ...overrides,
  };
}

function signRoomAction(
  actor: Ed25519Actor,
  action: RoomActionPayload,
  lamport: number,
  timestampMs = 10_000,
  actionId = `act-${lamport}`
): SignedRoomAction {
  const unsigned: Omit<SignedRoomAction, 'signatureHex'> = {
    actionId,
    actorPeerId: actor.peerId,
    actorName: actor.displayName,
    lamport,
    timestampMs,
    action,
  };
  const msgBytes = canonicalActionBytes(unsigned);
  const sigBytes = ed25519.sign(msgBytes, actor.secretKey);
  return {
    ...unsigned,
    signatureHex: bytesToHex(sigBytes),
  };
}

function makeMedia(overrides: Partial<ParsedMediaRef> = {}): ParsedMediaRef {
  return {
    providerId: 'youtube',
    sourceId: 'dQw4w9WgXcQ',
    canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    originalInput: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    title: 'Sample Video',
    isLive: false,
    aspectHint: '16:9',
    ...overrides,
  };
}

function createMockSocket(id: string): SignalSocketLike & {
  readonly sent: ServerSignalMessage[];
  closedCode: number | undefined;
  closedReason: string | undefined;
  readyState: number;
} {
  const sent: ServerSignalMessage[] = [];
  const sock = {
    id,
    readyState: 1,
    sent,
    closedCode: undefined as number | undefined,
    closedReason: undefined as string | undefined,
    send(data: string) {
      sent.push(JSON.parse(data) as ServerSignalMessage);
    },
    close(code?: number, reason?: string) {
      sock.closedCode = code;
      sock.closedReason = reason;
      sock.readyState = 3;
    },
  };
  return sock;
}

// ===========================================================================
// 1. E2EE Key Derivation & AES-256-GCM Encryption (src/transport/crypto.ts)
// ===========================================================================

describe('src/transport/crypto.ts — HKDF-SHA256 & AES-256-GCM', () => {
  it('derives deterministic 64-char hex publicTopicId and cryptographically separate AES-256-GCM cipherKey', async () => {
    const keysA1 = await deriveRoomKeys('room-alpha', 's3cr3t_B64Url_Key_1234567890');
    const keysA2 = await deriveRoomKeys('room-alpha', 's3cr3t_B64Url_Key_1234567890');
    const keysDiffRoom = await deriveRoomKeys('room-beta', 's3cr3t_B64Url_Key_1234567890');
    const keysDiffSecret = await deriveRoomKeys('room-alpha', 'other_B64Url_Key_9876543210');

    expect(keysA1.publicTopicId).toMatch(/^[0-9a-f]{64}$/);
    expect(keysA1.publicTopicId).toBe(keysA2.publicTopicId);
    expect(bytesToHex(keysA1.rawCipherKeyBytes)).toBe(bytesToHex(keysA2.rawCipherKeyBytes));
    expect(keysA1.rawCipherKeyBytes.byteLength).toBe(32);

    // Key separation: publicTopicId must not equal or expose cipherKey or raw secret
    expect(keysA1.publicTopicId).not.toBe(bytesToHex(keysA1.rawCipherKeyBytes));
    expect(keysA1.publicTopicId).not.toContain('s3cr3t');
    expect(keysA1.publicTopicId).not.toContain('room-alpha');

    // Domain separation across roomId and secret
    expect(keysA1.publicTopicId).not.toBe(keysDiffRoom.publicTopicId);
    expect(bytesToHex(keysA1.rawCipherKeyBytes)).not.toBe(
      bytesToHex(keysDiffRoom.rawCipherKeyBytes)
    );
    expect(keysA1.publicTopicId).not.toBe(keysDiffSecret.publicTopicId);
    expect(bytesToHex(keysA1.rawCipherKeyBytes)).not.toBe(
      bytesToHex(keysDiffSecret.rawCipherKeyBytes)
    );

    // Tracker info_hash derivation
    expect(deriveTrackerInfoHashHex(keysA1.publicTopicId)).toBe(
      keysA1.publicTopicId.slice(0, 40)
    );
  });

  it('rejects empty room secret', async () => {
    await expect(deriveRoomKeys('room-1', '   ')).rejects.toThrow();
  });

  it('round-trips AES-256-GCM payloads with unique 96-bit random IVs across calls', async () => {
    const keys = await deriveRoomKeys('room-gcm', 'AbCdEfGhIjKlMnOpQrStUvWxYz');
    const payload = { kind: 'chat-message', text: 'Hello, world! — café 123', nested: [1, true, null] };

    const enc1 = await encryptPayload(keys.cipherKey, payload, keys.publicTopicId);
    const enc2 = await encryptPayload(keys.cipherKey, payload, keys.publicTopicId);

    expect(isEncryptedPayload(enc1)).toBe(true);
    expect(enc1.v).toBe(1);
    expect(base64UrlToBytes(enc1.iv).byteLength).toBe(12); // 96-bit IV
    expect(base64UrlToBytes(enc2.iv).byteLength).toBe(12);
    expect(enc1.iv).not.toBe(enc2.iv);
    expect(enc1.ct).not.toBe(enc2.ct);

    const dec1 = await decryptPayload<typeof payload>(keys.cipherKey, enc1, keys.publicTopicId);
    const dec2 = await decryptPayload<typeof payload>(keys.cipherKey, enc2, keys.publicTopicId);
    expect(dec1).toEqual(payload);
    expect(dec2).toEqual(payload);
  });

  it('rejects AAD mismatch, 1-bit ciphertext tampering, IV tampering, and wrong room key', async () => {
    const keys = await deriveRoomKeys('room-sec', 'SecretKey_Alpha_001');
    const wrongKeys = await deriveRoomKeys('room-sec', 'SecretKey_Beta_002');
    const enc = await encryptPayload(keys.cipherKey, { ok: true }, keys.publicTopicId);

    // 1. AAD mismatch (expectedAad differs)
    await expect(
      decryptPayload(keys.cipherKey, enc, 'wrong-topic-aad')
    ).rejects.toThrow(/AAD mismatch/i);

    // 2. AAD tampered in transit (even if caller omits expectedAad)
    const tamperedAadPayload = { ...enc, aad: bytesToBase64Url(new Uint8Array([1, 2, 3])) };
    await expect(decryptPayload(keys.cipherKey, tamperedAadPayload)).rejects.toThrow();

    // 3. 1-bit ciphertext flip
    const ctBytes = base64UrlToBytes(enc.ct);
    ctBytes[0] = ctBytes[0]! ^ 0x01;
    const tamperedCt = { ...enc, ct: bytesToBase64Url(ctBytes) };
    await expect(
      decryptPayload(keys.cipherKey, tamperedCt, keys.publicTopicId)
    ).rejects.toThrow();

    // 4. 1-bit IV flip
    const ivBytes = base64UrlToBytes(enc.iv);
    ivBytes[ivBytes.length - 1] = ivBytes[ivBytes.length - 1]! ^ 0x80;
    const tamperedIv = { ...enc, iv: bytesToBase64Url(ivBytes) };
    await expect(
      decryptPayload(keys.cipherKey, tamperedIv, keys.publicTopicId)
    ).rejects.toThrow();

    // 5. Wrong room key
    await expect(
      decryptPayload(wrongKeys.cipherKey, enc, keys.publicTopicId)
    ).rejects.toThrow();
  });
});

// ===========================================================================
// 2. Cristian Clock Sync Estimator (src/sync/cristian.ts)
// ===========================================================================

describe('src/sync/cristian.ts — Cristian RTT & 5-sample sliding median', () => {
  it('computes exact (t1, t2, t3, t4) offset and RTT under normal latency', () => {
    // True offset (host - local) = +500 ms, one-way latency = 30 ms, host processing = 10 ms
    // t1 = 1000, t2 = 1530, t3 = 1540, t4 = 1070
    const sample = computeCristianSample(1000, 1530, 1540, 1070);
    expect(sample).not.toBeNull();
    expect(sample!.rttMs).toBe(60);
    expect(sample!.offsetMs).toBe(500);
    expect(sample!.recordedAtMs).toBe(1070);

    // Rejects non-monotonic t4 < t1 and non-finite inputs
    expect(computeCristianSample(2000, 2500, 2505, 1999)).toBeNull();
    expect(computeCristianSample(Number.NaN, 10, 11, 20)).toBeNull();
  });

  it('rejects extreme asymmetric jitter spikes via 5-sample sliding median', () => {
    const estimator = new CristianClockEstimator(5);

    // Helper: simulate a probe/reply with given true offset, uplink/downlink delays
    const pushProbe = (
      t1: number,
      trueOffsetMs: number,
      upDelayMs: number,
      downDelayMs: number,
      hostProcMs = 4
    ) => {
      const probe = estimator.createProbe(t1);
      const t2 = t1 + trueOffsetMs + upDelayMs;
      const t3 = t2 + hostProcMs;
      const t4 = t1 + upDelayMs + hostProcMs + downDelayMs;
      const reply = estimator.createReply(probe, t2, t3);
      return estimator.recordReply(reply, t4);
    };

    // 3 normal symmetric probes (offset = +250 ms, RTT = 40 ms)
    pushProbe(1_000, 250, 20, 20);
    pushProbe(4_000, 250, 22, 18); // offset = 252, rtt = 40
    pushProbe(7_000, 250, 19, 21); // offset = 249, rtt = 40

    // 2 extreme asymmetric jitter spikes:
    // Spike 1: huge uplink stall (1800ms up, 20ms down -> offset = +1140ms, rtt = 1820ms)
    pushProbe(10_000, 250, 1800, 20);
    // Spike 2: huge downlink stall (20ms up, 2400ms down -> offset = -940ms, rtt = 2420ms)
    const est = pushProbe(13_000, 250, 20, 2400);

    expect(est.sampleCount).toBe(5);
    // Sorted offsets: [-940, 249, 250, 252, 1140] -> median MUST be 250!
    expect(est.offsetMs).toBe(250);
    // Sorted RTTs: [40, 40, 40, 1820, 2420] -> median MUST be 40!
    expect(est.rttMs).toBe(40);
    expect(estimator.estimateHostNowMs(20_000)).toBe(20_250);
    expect(computeMedian([10, 20, 30, 40])).toBe(25);

    // After 5 more clean samples, window slides and spikes are fully evicted
    for (let i = 0; i < 5; i += 1) {
      pushProbe(20_000 + i * 3_000, 250, 20, 20);
    }
    const cleanEst = estimator.getEstimate();
    expect(cleanEst.offsetMs).toBe(250);
    expect(cleanEst.rttMs).toBe(40);
    expect(cleanEst.jitterMs).toBe(0);
  });
});

// ===========================================================================
// 3. PLL Sync Engine & Anti-Spoiler Live Alignment (src/sync/pll.ts)
// ===========================================================================

describe('src/sync/pll.ts — 3-tier PLL, presets, audio offset & live alignment', () => {
  const clockZero: ClockSyncEstimate = {
    offsetMs: 0,
    rttMs: 100,
    jitterMs: 5,
    sampleCount: 5,
    lastUpdatedAtMs: 10_000,
  };

  function makePlayingRef(overrides: Partial<PlaybackReference> = {}): PlaybackReference {
    return {
      media: makeMedia(),
      status: 'playing',
      positionSeconds: 100,
      referenceHostTimeMs: 10_000,
      playbackRate: 1.0,
      revision: 1,
      updatedByPeerId: 'host',
      waitingForPeerIds: [],
      ...overrides,
    };
  }

  it('enforces deadzone (<120 ms) and hysteresis exit (<35 ms) in balanced preset', () => {
    const pll = new PllSyncEngine('balanced', 0);
    const ref = makePlayingRef();

    // |Δt| = 100 ms (< 120 ms) -> stays in deadzone
    const d1 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 99.9,
      localPlaybackRate: 1.0,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    expect(d1.tier).toBe('deadzone');
    expect(d1.driftMs).toBe(-100);
    expect(d1.desiredPlaybackRate).toBe(1.0);
    expect(d1.shouldSeek).toBe(false);

    // |Δt| = 300 ms behind -> enters pll-nudge (1.04x..1.08x)
    const d2 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 99.7,
      localPlaybackRate: 1.0,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    expect(d2.tier).toBe('pll-nudge');
    expect(d2.desiredPlaybackRate).toBeGreaterThanOrEqual(PLL_PRESETS.balanced.behindMinMultiplier);
    expect(d2.desiredPlaybackRate).toBeLessThanOrEqual(PLL_PRESETS.balanced.behindMaxMultiplier);

    // Now |Δt| = 80 ms (below 120 ms deadzone, but above 35 ms hysteresis exit) -> MUST keep nudging!
    const d3 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 99.92,
      localPlaybackRate: d2.desiredPlaybackRate,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    expect(d3.tier).toBe('pll-nudge');

    // Now |Δt| = 30 ms (< 35 ms hysteresis exit) -> exits back to deadzone & restores 1.0x
    const d4 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 99.97,
      localPlaybackRate: d3.desiredPlaybackRate,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    expect(d4.tier).toBe('deadzone');
    expect(d4.desiredPlaybackRate).toBe(1.0);
    expect(d4.shouldChangeRate).toBe(true);
  });

  it('ramps smooth PLL rate nudge (1.04x-1.08x behind / 0.93x-0.96x ahead)', () => {
    const pllBehind = new PllSyncEngine('balanced', 0);
    const pllAhead = new PllSyncEngine('balanced', 0);
    const ref = makePlayingRef();

    const smallBehind = pllBehind.evaluate({
      reference: ref,
      localPositionSeconds: 99.8, // -200ms
      localPlaybackRate: 1.0,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    const largeBehind = pllBehind.evaluate({
      reference: ref,
      localPositionSeconds: 98.7, // -1300ms
      localPlaybackRate: 1.0,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    expect(smallBehind.tier).toBe('pll-nudge');
    expect(largeBehind.tier).toBe('pll-nudge');
    expect(smallBehind.desiredPlaybackRate).toBeGreaterThanOrEqual(1.04);
    expect(largeBehind.desiredPlaybackRate).toBeLessThanOrEqual(1.08);
    expect(largeBehind.desiredPlaybackRate).toBeGreaterThan(smallBehind.desiredPlaybackRate);

    const smallAhead = pllAhead.evaluate({
      reference: ref,
      localPositionSeconds: 100.2, // +200ms
      localPlaybackRate: 1.0,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    const largeAhead = pllAhead.evaluate({
      reference: ref,
      localPositionSeconds: 101.3, // +1300ms
      localPlaybackRate: 1.0,
      localNowMs: 10_000,
      clockEstimate: clockZero,
    });
    expect(smallAhead.tier).toBe('pll-nudge');
    expect(largeAhead.tier).toBe('pll-nudge');
    expect(smallAhead.desiredPlaybackRate).toBeLessThanOrEqual(0.96);
    expect(largeAhead.desiredPlaybackRate).toBeGreaterThanOrEqual(0.93);
    expect(largeAhead.desiredPlaybackRate).toBeLessThan(smallAhead.desiredPlaybackRate);
  });

  it('executes Guarded Hard Seek (>=1500 ms) targeting target + RTT/2 + audioOffset with exponential cooldown (1.5s->3s->6s->12s)', () => {
    const audioOffsetMs = 250; // +250 ms Bluetooth offset
    const pll = new PllSyncEngine('balanced', audioOffsetMs);
    const ref = makePlayingRef({ positionSeconds: 100, referenceHostTimeMs: 10_000 });
    const clock: ClockSyncEstimate = {
      offsetMs: 0,
      rttMs: 200, // RTT/2 = 0.1 s
      jitterMs: 4,
      sampleCount: 5,
      lastUpdatedAtMs: 10_000,
    };

    // 1st Hard Seek at t = 10_000 -> target = 100 + 0.25 (audioOffset) = 100.25; seekTarget = 100.25 + 0.1 (RTT/2) = 100.35
    const s1 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 95.0,
      localPlaybackRate: 1.0,
      localNowMs: 10_000,
      clockEstimate: clock,
    });
    expect(s1.tier).toBe('hard-seek');
    expect(s1.shouldSeek).toBe(true);
    expect(s1.seekTargetSeconds).toBeCloseTo(100.35, 3);
    expect(s1.diagnostics.hardSeekCooldownMs).toBe(INITIAL_HARD_SEEK_COOLDOWN_MS); // 1500ms

    // 1499ms later -> blocked by 1.5s cooldown, falls back to max PLL nudge
    const blocked1 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 95.0,
      localPlaybackRate: 1.0,
      localNowMs: 11_499,
      clockEstimate: clock,
    });
    expect(blocked1.shouldSeek).toBe(false);
    expect(blocked1.hardSeekBlockedByCooldown).toBe(true);
    expect(blocked1.tier).toBe('pll-nudge');
    expect(blocked1.desiredPlaybackRate).toBe(PLL_PRESETS.balanced.behindMaxMultiplier);

    // 2nd Hard Seek at t = 11_500 -> cooldown escalates to 3000ms
    const s2 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 95.0,
      localPlaybackRate: 1.0,
      localNowMs: 11_500,
      clockEstimate: clock,
    });
    expect(s2.shouldSeek).toBe(true);
    expect(s2.diagnostics.hardSeekCooldownMs).toBe(3_000);

    // 2999ms later -> blocked
    const blocked2 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 95.0,
      localPlaybackRate: 1.0,
      localNowMs: 14_499,
      clockEstimate: clock,
    });
    expect(blocked2.shouldSeek).toBe(false);
    expect(blocked2.hardSeekBlockedByCooldown).toBe(true);

    // 3rd Hard Seek at t = 14_500 -> cooldown escalates to 6000ms
    const s3 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 95.0,
      localPlaybackRate: 1.0,
      localNowMs: 14_500,
      clockEstimate: clock,
    });
    expect(s3.shouldSeek).toBe(true);
    expect(s3.diagnostics.hardSeekCooldownMs).toBe(6_000);

    // 4th Hard Seek at t = 20_500 -> cooldown escalates to 12000ms (max)
    const s4 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 95.0,
      localPlaybackRate: 1.0,
      localNowMs: 20_500,
      clockEstimate: clock,
    });
    expect(s4.shouldSeek).toBe(true);
    expect(s4.diagnostics.hardSeekCooldownMs).toBe(MAX_HARD_SEEK_COOLDOWN_MS); // 12000ms

    // 5th Hard Seek at t = 32_500 -> stays capped at 12000ms
    const s5 = pll.evaluate({
      reference: ref,
      localPositionSeconds: 95.0,
      localPlaybackRate: 1.0,
      localNowMs: 32_500,
      clockEstimate: clock,
    });
    expect(s5.shouldSeek).toBe(true);
    expect(s5.diagnostics.hardSeekCooldownMs).toBe(MAX_HARD_SEEK_COOLDOWN_MS);
  });

  it('supports strict / balanced / relaxed presets and clamps Bluetooth audio offset (-1000..+2000 ms)', () => {
    const strictPll = new PllSyncEngine('strict', -2500);
    expect(strictPll.getAudioOffsetMs()).toBe(-1_000);
    strictPll.setAudioOffsetMs(5000);
    expect(strictPll.getAudioOffsetMs()).toBe(2_000);
    strictPll.setAudioOffsetMs(0);

    const relaxedPll = new PllSyncEngine('relaxed', 0);
    const ref = makePlayingRef();

    // At 300ms drift: strict nudges, relaxed stays in deadzone (<400ms)
    expect(
      strictPll.evaluate({
        reference: ref,
        localPositionSeconds: 99.7,
        localPlaybackRate: 1.0,
        localNowMs: 10_000,
        clockEstimate: clockZero,
      }).tier
    ).toBe('pll-nudge');

    expect(
      relaxedPll.evaluate({
        reference: ref,
        localPositionSeconds: 99.7,
        localPlaybackRate: 1.0,
        localNowMs: 10_000,
        clockEstimate: clockZero,
      }).tier
    ).toBe('deadzone');

    // At 1200ms drift: strict hard-seeks (>=1000ms), relaxed nudges (<2500ms)
    expect(
      strictPll.evaluate({
        reference: ref,
        localPositionSeconds: 98.8,
        localPlaybackRate: 1.0,
        localNowMs: 10_000,
        clockEstimate: clockZero,
      }).tier
    ).toBe('hard-seek');

    expect(
      relaxedPll.evaluate({
        reference: ref,
        localPositionSeconds: 98.8,
        localPlaybackRate: 1.0,
        localNowMs: 10_000,
        clockEstimate: clockZero,
      }).tier
    ).toBe('pll-nudge');

    // Bluetooth offset shifts projected target position
    const targetWithOffset = projectTargetPositionSeconds(ref, clockZero, 10_000, 500);
    expect(targetWithOffset).toBeCloseTo(100.5, 3);
  });

  it('implements Anti-Spoiler Live Delay Alignment to Slowest Peer', () => {
    const a1 = createActor('p1', 'Alice');
    const a2 = createActor('p2', 'Bob');
    const a3 = createActor('p3', 'Carol');

    const slowest = computeSlowestLiveLatencySeconds([
      makeParticipant(a1, 'host', 1000, { liveLatencySeconds: 2.5 }),
      makeParticipant(a2, 'viewer', 2000, { liveLatencySeconds: 7.4 }),
      makeParticipant(a3, 'viewer', 3000, { liveLatencySeconds: 18.0, isConnected: false }), // disconnected ignored
    ]);
    expect(slowest).toBe(7.4);

    const pll = new PllSyncEngine('balanced', 0);
    const liveRef = makePlayingRef({
      media: makeMedia({ providerId: 'twitch', isLive: true }),
      targetLiveLatencySeconds: 7.4,
    });

    // Local peer is at 2.4s latency -> 5.0s ahead of slowest peer (spoiler risk!) -> seeks back 5.0s
    const dSeek = pll.evaluate({
      reference: liveRef,
      localPositionSeconds: 500,
      localPlaybackRate: 1.0,
      localNowMs: 20_000,
      clockEstimate: clockZero,
      localLiveLatencySeconds: 2.4,
      alignLiveDelayToSlowest: true,
    });
    expect(dSeek.tier).toBe('hard-seek');
    expect(dSeek.shouldSeek).toBe(true);
    expect(dSeek.seekTargetSeconds).toBeCloseTo(495.0, 2);
    expect(dSeek.liveAlignmentDelaySeconds).toBe(7.4);

    // Local peer is 1.0s ahead (6.4s vs 7.4s) -> gently slows playback rate
    const dNudge = pll.evaluate({
      reference: liveRef,
      localPositionSeconds: 500,
      localPlaybackRate: 1.0,
      localNowMs: 25_000,
      clockEstimate: clockZero,
      localLiveLatencySeconds: 6.4,
      alignLiveDelayToSlowest: true,
    });
    expect(dNudge.tier).toBe('pll-nudge');
    expect(dNudge.desiredPlaybackRate).toBeLessThan(1.0);

    // Local peer is already at 7.4s -> deadzone
    const dAligned = pll.evaluate({
      reference: liveRef,
      localPositionSeconds: 500,
      localPlaybackRate: 1.0,
      localNowMs: 30_000,
      clockEstimate: clockZero,
      localLiveLatencySeconds: 7.4,
      alignLiveDelayToSlowest: true,
    });
    expect(dAligned.tier).toBe('deadzone');
    expect(dAligned.desiredPlaybackRate).toBe(1.0);
  });
});

// ===========================================================================
// 4. State Machine, Governance, Moderation & Deterministic Failover
// ===========================================================================

describe('src/sync/state-machine.ts & failover.ts — Auth, Governance, Moderation, Failover', () => {
  it('verifies valid Ed25519 SignedRoomAction and rejects forged or tampered signatures', () => {
    const alice = createActor('peer-alice', 'Alice');
    const mallory = createActor('peer-mallory', 'Mallory');

    const validSigned = signRoomAction(alice, { type: 'pause', positionSeconds: 42.5 }, 2);
    expect(verifySignedAction(validSigned, alice.publicKeyHex)).toBe(true);

    // Wrong public key
    expect(verifySignedAction(validSigned, mallory.publicKeyHex)).toBe(false);

    // Tampered action payload (changed positionSeconds)
    const tamperedPayload: SignedRoomAction = {
      ...validSigned,
      action: { type: 'pause', positionSeconds: 99.0 },
    };
    expect(verifySignedAction(tamperedPayload, alice.publicKeyHex)).toBe(false);

    // Tampered lamport
    const tamperedLamport: SignedRoomAction = { ...validSigned, lamport: 999 };
    expect(verifySignedAction(tamperedLamport, alice.publicKeyHex)).toBe(false);

    // Tampered signature hex (flip first nibble)
    const flippedNibble = validSigned.signatureHex![0] === '0' ? '1' : '0';
    const tamperedSig: SignedRoomAction = {
      ...validSigned,
      signatureHex: flippedNibble + validSigned.signatureHex!.slice(1),
    };
    expect(verifySignedAction(tamperedSig, alice.publicKeyHex)).toBe(false);

    // Missing signature
    const unsigned: SignedRoomAction = { ...validSigned, signatureHex: undefined };
    expect(verifySignedAction(unsigned, alice.publicKeyHex)).toBe(false);
  });

  it('enforces governance presets: cinema, dj-queue (add + vote-to-skip), open-party (with attribution)', () => {
    const host = createActor('host-1', 'Host');
    const viewer1 = createActor('viewer-1', 'Alex');
    const viewer2 = createActor('viewer-2', 'Maya');

    // --- CINEMA ---
    let snap = createInitialSnapshot({
      roomId: 'room-gov',
      host: makeParticipant(host, 'host', 1_000),
      governancePreset: 'cinema',
      initialMedia: makeMedia({ sourceId: 'vid-0', title: 'Opening Film' }),
      nowMs: 1_000,
    });
    snap = upsertParticipant(snap, makeParticipant(viewer1, 'viewer', 2_000), 2_000);
    snap = upsertParticipant(snap, makeParticipant(viewer2, 'viewer', 3_000), 3_000);

    const cinemaPause = applyRoomAction(
      snap,
      signRoomAction(viewer1, { type: 'pause', positionSeconds: 10 }, 2),
      4_000
    );
    expect(cinemaPause.applied).toBe(false);

    const cinemaSeek = applyRoomAction(
      snap,
      signRoomAction(viewer1, { type: 'seek', positionSeconds: 20 }, 3),
      4_000
    );
    expect(cinemaSeek.applied).toBe(false);

    const cinemaQueueAdd = applyRoomAction(
      snap,
      signRoomAction(viewer1, { type: 'queueAdd', media: makeMedia({ sourceId: 'vid-1' }) }, 4),
      4_000
    );
    expect(cinemaQueueAdd.applied).toBe(false);

    // --- DJ-QUEUE ---
    const toDj = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'setGovernance', patch: { preset: 'dj-queue' } }, 5),
      5_000
    );
    expect(toDj.applied).toBe(true);
    snap = toDj.snapshot;
    expect(snap.governance).toEqual(createDefaultGovernance('dj-queue'));

    // Viewer still cannot pause/seek in dj-queue
    expect(
      applyRoomAction(
        snap,
        signRoomAction(viewer1, { type: 'pause', positionSeconds: 10 }, 6),
        6_000
      ).applied
    ).toBe(false);

    // Viewer CAN add to queue
    const addRes = applyRoomAction(
      snap,
      signRoomAction(
        viewer1,
        { type: 'queueAdd', media: makeMedia({ sourceId: 'vid-next', title: 'Next Track' }) },
        7
      ),
      7_000
    );
    expect(addRes.applied).toBe(true);
    snap = addRes.snapshot;
    expect(snap.queue).toHaveLength(1);

    // Vote-to-Skip: 3 connected peers, threshold >50% (needs 2 votes)
    // 1st vote (viewer1): 1/3 = 33.3% -> does NOT skip yet
    const vote1 = applyRoomAction(
      snap,
      signRoomAction(viewer1, { type: 'voteSkip', itemId: 'current' }, 8),
      8_000
    );
    expect(vote1.applied).toBe(true);
    snap = vote1.snapshot;
    expect(snap.playback.media?.sourceId).toBe('vid-0');
    expect(getCurrentTrackVoteSkipPeerIds(snap)).toEqual(['viewer-1']);
    expect(snap.queue[0]?.voteSkipPeerIds).toEqual([]);

    // Duplicate vote from viewer1 still does NOT cross threshold
    const dupVote = applyRoomAction(
      snap,
      signRoomAction(viewer1, { type: 'voteSkip', itemId: 'current' }, 9),
      8_500
    );
    snap = dupVote.snapshot;
    expect(snap.playback.media?.sourceId).toBe('vid-0');

    // 2nd vote (viewer2): 2/3 = 66.7% > 50% -> skips current item & plays queued track!
    const vote2 = applyRoomAction(
      snap,
      signRoomAction(viewer2, { type: 'voteSkip', itemId: 'current' }, 10),
      9_000
    );
    expect(vote2.applied).toBe(true);
    expect(vote2.attribution?.actionType).toBe('skip');
    snap = vote2.snapshot;
    expect(snap.playback.media?.sourceId).toBe('vid-next');
    expect(snap.queue).toHaveLength(0);
    expect(snap.history[0]?.media.sourceId).toBe('vid-0');

    // --- OPEN-PARTY ---
    snap = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'setGovernance', patch: { preset: 'open-party' } }, 11),
      10_000
    ).snapshot;

    const openPause = applyRoomAction(
      snap,
      signRoomAction(viewer1, { type: 'pause', positionSeconds: 42.18 }, 12),
      11_000
    );
    expect(openPause.applied).toBe(true);
    expect(openPause.snapshot.playback.status).toBe('paused');
    expect(openPause.snapshot.playback.positionSeconds).toBe(42.18);
    expect(openPause.attribution).toMatchObject({
      actorPeerId: 'viewer-1',
      actorName: 'Alex',
      actionType: 'pause',
      positionSeconds: 42.18,
      canQuickResume: true,
    });

    const openSeek = applyRoomAction(
      openPause.snapshot,
      signRoomAction(viewer2, { type: 'seek', positionSeconds: 120 }, 13),
      12_000
    );
    expect(openSeek.applied).toBe(true);
    expect(openSeek.attribution).toMatchObject({
      actorPeerId: 'viewer-2',
      actorName: 'Maya',
      actionType: 'seek',
      positionSeconds: 120,
    });
  });

  it('handles Wait on Buffering Peers (>2s stall soft-pauses, skip wait resumes)', () => {
    const host = createActor('host-1', 'Host');
    const anna = createActor('viewer-anna', 'Anna');

    let snap = createInitialSnapshot({
      roomId: 'room-buf',
      host: makeParticipant(host, 'host', 1_000),
      initialMedia: makeMedia(),
      nowMs: 1_000,
    });
    snap = upsertParticipant(snap, makeParticipant(anna, 'viewer', 2_000), 2_000);
    snap = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'play', positionSeconds: 50 }, 2),
      5_000
    ).snapshot;

    // Anna reports buffering at t = 6000
    snap = applyRoomAction(
      snap,
      signRoomAction(anna, { type: 'reportBuffering', isBuffering: true }, 3),
      6_000
    ).snapshot;

    const bufferingSince = new Map<string, number>([['viewer-anna', 6_000]]);

    // At 7999ms (1999ms < 2000ms threshold): still playing
    const beforeThreshold = evaluateBufferingWait(snap, bufferingSince, 7_999);
    expect(beforeThreshold.snapshot.playback.status).toBe('playing');

    // At 8000ms (>= 2000ms threshold): soft-pauses into buffering-wait
    const stalled = evaluateBufferingWait(snap, bufferingSince, 8_000);
    expect(stalled.snapshot.playback.status).toBe('buffering-wait');
    expect(stalled.snapshot.playback.waitingForPeerIds).toEqual(['viewer-anna']);
    expect(stalled.attribution).toMatchObject({
      actorPeerId: 'viewer-anna',
      actorName: 'Anna',
      actionType: 'buffering-wait',
      canSkipWait: true,
    });

    // Host invokes skipBufferingWait -> immediately resumes playback
    const resumed = applyRoomAction(
      stalled.snapshot,
      signRoomAction(host, { type: 'skipBufferingWait' }, 4),
      9_000
    );
    expect(resumed.applied).toBe(true);
    expect(resumed.snapshot.playback.status).toBe('playing');
    expect(resumed.snapshot.playback.waitingForPeerIds).toEqual([]);
  });

  it('starts and cancels synchronized 3-2-1 Countdown', () => {
    const host = createActor('host-1', 'Host');
    const viewer = createActor('viewer-1', 'Viewer');
    let snap = createInitialSnapshot({
      roomId: 'room-cd',
      host: makeParticipant(host, 'host', 1_000),
      governancePreset: 'cinema',
      nowMs: 1_000,
    });
    snap = upsertParticipant(snap, makeParticipant(viewer, 'viewer', 2_000), 2_000);

    // Viewer blocked in cinema mode
    expect(
      applyRoomAction(
        snap,
        signRoomAction(viewer, { type: 'startCountdown', label: 'Netflix Sync', durationSeconds: 3 }, 2),
        3_000
      ).applied
    ).toBe(false);

    // Host starts 3-2-1 countdown
    const started = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'startCountdown', label: 'Netflix Sync', durationSeconds: 3 }, 3),
      5_000
    );
    expect(started.applied).toBe(true);
    expect(started.snapshot.countdown).toEqual({
      active: true,
      label: 'Netflix Sync',
      startsAtHostTimeMs: 5_000,
      durationSeconds: 3,
      initiatedByPeerId: 'host-1',
    });

    // Host cancels countdown
    const cancelled = applyRoomAction(
      started.snapshot,
      signRoomAction(host, { type: 'cancelCountdown' }, 4),
      6_000
    );
    expect(cancelled.applied).toBe(true);
    expect(cancelled.snapshot.countdown).toBeNull();
  });

  it('enforces moderation: room lock, knock-to-join, Co-Host promotion, kick/ban by Ed25519 pubkey & Telegram ID', () => {
    const host = createActor('host-1', 'Host', 1001);
    const mod = createActor('peer-mod', 'Mod', 1002);
    const guest = createActor('peer-guest', 'Guest', 1003);
    const troublemaker = createActor('peer-bad', 'Troll', 9999);

    let snap = createInitialSnapshot({
      roomId: 'room-mod',
      host: makeParticipant(host, 'host', 1_000),
      nowMs: 1_000,
    });
    snap = upsertParticipant(snap, makeParticipant(mod, 'viewer', 2_000), 2_000);
    snap = upsertParticipant(snap, makeParticipant(troublemaker, 'viewer', 3_000), 3_000);

    // Lock room & enable knock-to-join
    snap = applyRoomAction(
      snap,
      signRoomAction(
        host,
        { type: 'setGovernance', patch: { roomLocked: true, knockToJoinEnabled: true } },
        2
      ),
      4_000
    ).snapshot;
    expect(snap.governance.roomLocked).toBe(true);
    expect(snap.governance.knockToJoinEnabled).toBe(true);

    // Pending knock added & approved/rejected
    snap = addPendingKnock(snap, {
      peerId: guest.peerId,
      displayName: guest.displayName,
      avatarHue: 120,
      telegramUserId: guest.telegramUserId,
      requestedAtMs: 4_500,
    });
    expect(snap.pendingKnocks).toHaveLength(1);

    // Viewer cannot approve knocks
    expect(
      applyRoomAction(
        snap,
        signRoomAction(mod, { type: 'approveKnock', targetPeerId: guest.peerId, approved: true }, 3),
        5_000
      ).applied
    ).toBe(false);

    // Host promotes mod to Co-Host
    snap = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'setParticipantRole', targetPeerId: mod.peerId, role: 'co-host' }, 4),
      5_100
    ).snapshot;
    expect(snap.participants.find((p) => p.peerId === mod.peerId)?.role).toBe('co-host');

    // Co-Host CAN approve knock, but CANNOT promote others or kick Host
    const approved = applyRoomAction(
      snap,
      signRoomAction(mod, { type: 'approveKnock', targetPeerId: guest.peerId, approved: true }, 5),
      5_200
    );
    expect(approved.applied).toBe(true);
    expect(approved.snapshot.pendingKnocks).toHaveLength(0);
    snap = approved.snapshot;

    expect(
      canPerformAction(snap, mod.peerId, {
        type: 'setParticipantRole',
        targetPeerId: troublemaker.peerId,
        role: 'co-host',
      }).allowed
    ).toBe(false);
    expect(
      canPerformAction(snap, mod.peerId, { type: 'kickPeer', targetPeerId: host.peerId }).allowed
    ).toBe(false);

    // Co-Host bans troublemaker -> banned by both peerId (Ed25519 identity) and Telegram ID
    const banned = applyRoomAction(
      snap,
      signRoomAction(mod, { type: 'banPeer', targetPeerId: troublemaker.peerId, reason: 'Spam' }, 6),
      6_000
    );
    expect(banned.applied).toBe(true);
    snap = banned.snapshot;
    expect(snap.participants.some((p) => p.peerId === troublemaker.peerId)).toBe(false);
    expect(isPeerBanned(snap, troublemaker.peerId)).toBe(true);
    // Rejoining with a brand-new Ed25519 peerId but same Telegram user ID is still banned!
    expect(isPeerBanned(snap, 'brand-new-peer-id', 9999)).toBe(true);
    expect(isPeerBanned(snap, 'other-clean-peer', 7777)).toBe(false);
  });

  it('enforces slow-mode chat throttling and reaction cooldown in RoomSessionController', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);

    const viewerActor = createActor('viewer-slow', 'SlowViewer');
    const hostActor = createActor('host-main', 'Host');

    const sentEnvelopes: Array<Record<string, unknown>> = [];
    const envelopeListeners: Array<(env: TransportEnvelope) => void> = [];

    const viewerIdentity: PeerIdentity = {
      peerId: viewerActor.peerId,
      publicKeyHex: viewerActor.publicKeyHex,
      displayName: viewerActor.displayName,
      avatarHue: 180,
      isVerifiedTelegram: false,
      platform: 'web-pwa',
    };

    const mockPlatform: PlatformBridge = {
      kind: 'web-pwa',
      init: async () => {},
      destroy: () => {},
      getIdentity: async () => viewerIdentity,
      updateDisplayName: async () => viewerIdentity,
      signPayload: async (payload: Uint8Array) => ed25519.sign(payload, viewerActor.secretKey),
      verifySignature: async () => true,
      detectPreferredLocale: () => 'en',
      getInitialInvite: () => null,
      buildShareLinks: () => ({
        webUrl: 'https://example.com',
        telegramUrl: 'https://t.me/bot/app',
        startAppParam: 'r_test__k_secret',
      }),
      shareInvite: async () => true,
      copyText: async () => true,
      openExternalLink: () => {},
      getViewportMetrics: () => ({
        width: 1280,
        height: 800,
        stableHeight: 800,
        visualViewportHeight: 800,
        visualViewportOffsetTop: 0,
        keyboardInsetBottom: 0,
        isKeyboardOpen: false,
        isFullscreen: false,
        isLandscape: true,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
        contentSafeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      }),
      onViewportChange: () => () => {},
      getLifecycleState: () => 'active',
      onLifecycleChange: () => () => {},
      getTelegramTheme: () => null,
      onTelegramThemeChange: () => () => {},
      setChromeColors: () => {},
      setBackButton: () => () => {},
      triggerHaptic: () => {},
      requestFullscreen: async () => true,
      exitFullscreen: async () => {},
      lockOrientation: async () => true,
      setWakeLock: async () => true,
      updateMediaSession: () => {},
      getNetworkInfo: () => ({
        saveData: false,
        effectiveType: '4g',
        isMeteredLikely: false,
      }),
      onNetworkInfoChange: () => () => {},
      supportsDisplayCapture: () => false,
      supportsAlwaysOnTop: () => false,
    };

    const emptyHealth: TransportHealthSummary = {
      topology: 'mesh',
      activePrimaryTransport: 'none',
      selfRoute: 'disconnected',
      connectedP2PPeers: 0,
      totalKnownPeers: 0,
      relays: [],
      peers: [],
      isServerlessOnly: true,
      relayFallbackForced: false,
    };

    const mockTransport: TransportBus = {
      connect: async (params) => deriveRoomKeys(params.roomId, params.roomSecret),
      disconnect: async () => {},
      updateRole: () => {},
      updateNetworkConfig: async () => {},
      send: async (env) => {
        sentEnvelopes.push(env as unknown as Record<string, unknown>);
      },
      forceRelayFallback: () => {},
      setLocalMediaStream: async () => {},
      setLocalVoiceStream: async () => {},
      getPeerConnections: () => new Map(),
      getHealthSummary: () => emptyHealth,
      collectTelemetry: async () => emptyHealth,
      onEnvelope: (cb) => {
        envelopeListeners.push(cb);
        return () => {
          const idx = envelopeListeners.indexOf(cb);
          if (idx >= 0) envelopeListeners.splice(idx, 1);
        };
      },
      onPeerJoin: () => () => {},
      onPeerLeave: () => () => {},
      onHealthChange: () => () => {},
      onRemoteMediaStream: () => () => {},
      connectStreamChat: async () => {},
      disconnectStreamChat: () => {},
      onStreamChatMessage: () => () => {},
    };

    const mockNetConfig: NetworkUserConfig = {
      signalingMode: 'serverless',
      signalingServerUrl: '',
      enableMicroSignaling: false,
      nostrRelays: [],
      enableNostr: false,
      trackerUrls: [],
      enableTrackerFallback: false,
      forceRelayFallback: false,
      customIceServers: [],
      matrix: {
        enabled: false,
        homeserverUrl: '',
        roomIdOrAlias: '',
      },
    };

    const controller = createRoomSessionController({
      platform: mockPlatform,
      transport: mockTransport,
      getNetworkConfig: () => mockNetConfig,
      persistSnapshot: async () => {},
      loadSnapshot: async () => null,
    });

    await controller.joinRoom('room-throttle', 'Secret_Throttle_1234');

    // Feed authoritative snapshot from Host with slowModeSeconds = 5 and reactionCooldownMs = 2000
    let snap = createInitialSnapshot({
      roomId: 'room-throttle',
      host: makeParticipant(hostActor, 'host', 90_000),
      nowMs: 90_000,
    });
    snap = upsertParticipant(snap, makeParticipant(viewerActor, 'viewer', 95_000), 95_000);
    snap = applyRoomAction(
      snap,
      signRoomAction(
        hostActor,
        { type: 'setGovernance', patch: { slowModeSeconds: 5, reactionCooldownMs: 2_000 } },
        2
      ),
      96_000
    ).snapshot;

    for (const cb of envelopeListeners) {
      cb({
        id: 'env-snap-1',
        roomId: 'room-throttle',
        senderPeerId: hostActor.peerId,
        kind: 'room-snapshot',
        lamport: snap.lamport.counter,
        sentAtMs: 100_000,
        transport: 'webrtc-dc',
        reliability: 'reliable-ordered',
        payload: snap,
      });
    }

    await vi.advanceTimersByTimeAsync(10);
    sentEnvelopes.length = 0;

    // Chat slow-mode (5s): 1st message passes, 2nd at +2s is throttled, 3rd at +5s passes
    await controller.sendChatMessage('First message');
    expect(sentEnvelopes.filter((e) => e.kind === 'chat-message')).toHaveLength(1);

    vi.advanceTimersByTime(2_000);
    await controller.sendChatMessage('Blocked by slow mode');
    expect(sentEnvelopes.filter((e) => e.kind === 'chat-message')).toHaveLength(1);

    vi.advanceTimersByTime(3_000);
    await controller.sendChatMessage('Allowed after 5s');
    expect(sentEnvelopes.filter((e) => e.kind === 'chat-message')).toHaveLength(2);

    // Reaction cooldown (2s): 1st passes, 2nd at +1s blocked, 3rd at +2s passes
    await controller.sendReaction('fire');
    expect(sentEnvelopes.filter((e) => e.kind === 'reaction')).toHaveLength(1);

    vi.advanceTimersByTime(1_000);
    await controller.sendReaction('laugh');
    expect(sentEnvelopes.filter((e) => e.kind === 'reaction')).toHaveLength(1);

    vi.advanceTimersByTime(1_000);
    await controller.sendReaction('heart');
    expect(sentEnvelopes.filter((e) => e.kind === 'reaction')).toHaveLength(2);

    controller.destroy();
    vi.useRealTimers();
  });

  it('deterministically elects the longest-connected Co-Host (or longest-connected Viewer) across all peers on >4.5s timeout without losing queue/playback', () => {
    const host = createActor('host-0', 'OriginalHost');
    const coHostLate = createActor('cohost-late', 'CoHostLate');
    const coHostEarly = createActor('cohost-early', 'CoHostEarly');
    const viewerEarliest = createActor('viewer-early', 'ViewerEarly');
    const viewerLate = createActor('viewer-late', 'ViewerLate');

    let snap = createInitialSnapshot({
      roomId: 'room-failover',
      host: makeParticipant(host, 'host', 1_000),
      initialMedia: makeMedia({ sourceId: 'movie-1', title: 'Feature Film' }),
      nowMs: 1_000,
    });
    // Viewer joined earlier than Co-Hosts, but Co-Host priority MUST win!
    snap = upsertParticipant(snap, makeParticipant(viewerEarliest, 'viewer', 1_500), 1_500);
    snap = upsertParticipant(snap, makeParticipant(coHostEarly, 'viewer', 2_000), 2_000);
    snap = upsertParticipant(snap, makeParticipant(coHostLate, 'viewer', 3_000), 3_000);
    snap = upsertParticipant(snap, makeParticipant(viewerLate, 'viewer', 4_000), 4_000);
    // Promote Co-Hosts via authenticated Host action (C1 prevents self-claiming role in upsertParticipant)
    snap = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'setParticipantRole', targetPeerId: coHostEarly.peerId, role: 'co-host' }, 2),
      2_100
    ).snapshot;
    snap = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'setParticipantRole', targetPeerId: coHostLate.peerId, role: 'co-host' }, 3),
      3_100
    ).snapshot;

    // Start playback & populate queue before Host disappears
    snap = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'play', positionSeconds: 120 }, 2),
      10_000
    ).snapshot;
    snap = applyRoomAction(
      snap,
      signRoomAction(host, { type: 'queueAdd', media: makeMedia({ sourceId: 'movie-2' }) }, 3),
      10_500
    ).snapshot;

    // 1. Ranking: CoHostEarly (rank 0) > CoHostLate (rank 1) > ViewerEarly (rank 2) > ViewerLate (rank 3)
    const ranked = rankHostCandidates(snap.participants, host.peerId);
    expect(ranked.map((p) => p.peerId)).toEqual([
      'cohost-early',
      'cohost-late',
      'viewer-early',
      'viewer-late',
    ]);
    expect(selectNextHost(snap.participants, host.peerId)?.peerId).toBe('cohost-early');

    // 2. Watchdog across all peers with last heartbeat at t = 10_000
    const wdCoEarly = new HostFailoverWatchdog(HOST_HEARTBEAT_TIMEOUT_MS, FAILOVER_RANK_STAGGER_MS, 10_000);
    const wdCoLate = new HostFailoverWatchdog(HOST_HEARTBEAT_TIMEOUT_MS, FAILOVER_RANK_STAGGER_MS, 10_000);
    const wdViewer = new HostFailoverWatchdog(HOST_HEARTBEAT_TIMEOUT_MS, FAILOVER_RANK_STAGGER_MS, 10_000);

    // At 14_500 (elapsed == 4500ms, not > 4500ms): nobody claims yet
    expect(
      wdCoEarly.evaluate({ snapshot: snap, localPeerId: 'cohost-early', nowMs: 14_500 }).shouldClaim
    ).toBe(false);

    // At 14_501 (elapsed == 4501ms > 4500ms):
    // EVERY peer agrees selectedNextHostPeerId === 'cohost-early', and ONLY Rank 0 claims!
    const dEarly = wdCoEarly.evaluate({ snapshot: snap, localPeerId: 'cohost-early', nowMs: 14_501 });
    const dLate = wdCoLate.evaluate({ snapshot: snap, localPeerId: 'cohost-late', nowMs: 14_501 });
    const dViewer = wdViewer.evaluate({ snapshot: snap, localPeerId: 'viewer-early', nowMs: 14_501 });

    expect(dEarly.selectedNextHostPeerId).toBe('cohost-early');
    expect(dLate.selectedNextHostPeerId).toBe('cohost-early');
    expect(dViewer.selectedNextHostPeerId).toBe('cohost-early');

    expect(dEarly.shouldClaim).toBe(true);
    expect(dEarly.newEpoch).toBe(2);
    expect(dLate.shouldClaim).toBe(false); // staggered by 1500ms
    expect(dViewer.shouldClaim).toBe(false); // staggered by 3000ms

    // Apply claimHost by cohost-early at t = 14_501 -> preserves queue & projected playback position (120 + 4.501 = 124.501s)
    const claimed = applyRoomAction(
      snap,
      signRoomAction(coHostEarly, { type: 'claimHost', newEpoch: 2 }, 4),
      14_501
    );
    expect(claimed.applied).toBe(true);
    expect(claimed.snapshot.hostPeerId).toBe('cohost-early');
    expect(claimed.snapshot.hostEpoch).toBe(2);
    expect(claimed.snapshot.queue).toHaveLength(1);
    expect(claimed.snapshot.queue[0]?.media.sourceId).toBe('movie-2');
    expect(claimed.snapshot.playback.media?.sourceId).toBe('movie-1');
    expect(claimed.snapshot.playback.status).toBe('playing');
    expect(claimed.snapshot.playback.positionSeconds).toBeCloseTo(124.501, 2);

    // Stale epoch claimHost is rejected
    expect(
      applyRoomAction(
        claimed.snapshot,
        signRoomAction(coHostLate, { type: 'claimHost', newEpoch: 2 }, 5),
        15_000
      ).applied
    ).toBe(false);

    // Merge snapshots: higher hostEpoch always wins regardless of Lamport
    const merged = mergeSnapshots(snap, claimed.snapshot);
    expect(merged.hostPeerId).toBe('cohost-early');
    expect(merged.hostEpoch).toBe(2);

    // 3. When NO Co-Hosts are connected, longest-connected Viewer is deterministically elected
    let viewerOnlySnap = markParticipantDisconnected(snap, 'cohost-early', 12_000);
    viewerOnlySnap = markParticipantDisconnected(viewerOnlySnap, 'cohost-late', 12_000);
    expect(selectNextHost(viewerOnlySnap.participants, host.peerId)?.peerId).toBe('viewer-early');
  });
});

// ===========================================================================
// 5. Twitch IRCv3 Parser & Nostr NIP-01 / BIP-340 Schnorr
// ===========================================================================

describe('src/transport/twitch-irc.ts — IRCv3 tag/badge/message parsing', () => {
  it('unescapes IRCv3 tag escape sequences accurately', () => {
    expect(unescapeIrcTagValue('Hello\\sWorld\\:test\\\\slash\\r\\n')).toBe(
      'Hello World;test\\slash\r\n'
    );
  });

  it('parses full Twitch PRIVMSG with tags, badges, color, display-name, and colons in text', () => {
    const raw =
      '@badge-info=subscriber/24;badges=broadcaster/1,subscriber/12,turbo/1;color=#1E90FF;display-name=Studio\\sHost;id=msg-987;tmi-sent-ts=1735000000123 :studiohost!studiohost@studiohost.tmi.twitch.tv PRIVMSG #KadrLive :gg :wp everyone!';

    const parsed = parseIrcLine(raw);
    expect(parsed).not.toBeNull();
    expect(parsed!.command).toBe('PRIVMSG');
    expect(parsed!.tags['display-name']).toBe('Studio Host');
    expect(parsed!.tags.color).toBe('#1E90FF');
    expect(parsed!.trailing).toBe('gg :wp everyone!');

    const msg = parseTwitchPrivmsg(parsed!, 'fallback');
    expect(msg).not.toBeNull();
    expect(msg).toEqual({
      id: 'msg-987',
      source: 'twitch',
      channel: 'kadrlive',
      author: 'Studio Host',
      authorColor: '#1E90FF',
      badges: ['broadcaster', 'subscriber', 'turbo'],
      text: 'gg :wp everyone!',
      timestampMs: 1735000000123,
    });
  });

  it('handles missing display-name, invalid color, empty badges, non-PRIVMSG, and channel URL normalization', () => {
    const raw = '@badges=;color=invalid;display-name= :anon_user!anon@tmi.twitch.tv PRIVMSG #esports :nice shot';
    const parsed = parseIrcLine(raw)!;
    const msg = parseTwitchPrivmsg(parsed, 'esports')!;
    expect(msg.author).toBe('anon_user');
    expect(msg.authorColor).toBeUndefined();
    expect(msg.badges).toEqual([]);

    const ping = parseIrcLine('PING :tmi.twitch.tv')!;
    expect(ping.command).toBe('PING');
    expect(parseTwitchPrivmsg(ping, 'esports')).toBeNull();

    expect(normalizeTwitchChannel('https://www.twitch.tv/LofiGirl?referrer=raid')).toBe('lofigirl');
    expect(normalizeTwitchChannel('  #MyChannel  ')).toBe('mychannel');
  });
});

describe('src/transport/nostr-e2ee.ts — NIP-01 Event & BIP-340 Schnorr Signatures', () => {
  it('creates and verifies valid NIP-01 events with BIP-340 Schnorr signatures', () => {
    const kp = generateNostrKeypair();
    expect(kp.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(kp.secretKey.byteLength).toBe(32);

    const event = createSignedNostrEvent(kp, {
      kind: NOSTR_KIND_EPHEMERAL,
      tags: [['t', 'a'.repeat(64)], ['expiration', '1900000000']],
      content: JSON.stringify({ v: 1, iv: 'abc', ct: 'def' }),
      createdAtSec: 1735000000,
    });

    expect(event.id).toBe(computeNostrEventId(event));
    expect(event.id).toMatch(/^[0-9a-f]{64}$/);
    expect(event.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(verifyNostrEvent(event)).toBe(true);

    // Persistent kind also verifies
    const persistent = createSignedNostrEvent(kp, {
      kind: NOSTR_KIND_PERSISTENT,
      tags: [['t', 'b'.repeat(64)]],
      content: 'encrypted-chat',
    });
    expect(verifyNostrEvent(persistent)).toBe(true);
  });

  it('rejects tampered content, tags, id, signature, or wrong pubkey', () => {
    const kp1 = generateNostrKeypair();
    const kp2 = generateNostrKeypair();

    const event = createSignedNostrEvent(kp1, {
      kind: NOSTR_KIND_PERSISTENT,
      tags: [['t', 'c'.repeat(64)]],
      content: 'original-ciphertext',
      createdAtSec: 1735000100,
    });

    // Tampered content (id mismatch)
    expect(verifyNostrEvent({ ...event, content: 'tampered-ciphertext' })).toBe(false);

    // Tampered content with recomputed id (signature mismatch!)
    const forgedUnsigned = { ...event, content: 'tampered-ciphertext' };
    const forgedId = computeNostrEventId(forgedUnsigned);
    expect(verifyNostrEvent({ ...forgedUnsigned, id: forgedId })).toBe(false);

    // Tampered tags
    expect(verifyNostrEvent({ ...event, tags: [['t', 'd'.repeat(64)]] })).toBe(false);

    // Tampered signature
    const badSig = (event.sig[0] === 'a' ? 'b' : 'a') + event.sig.slice(1);
    expect(verifyNostrEvent({ ...event, sig: badSig })).toBe(false);

    // Wrong pubkey
    expect(verifyNostrEvent({ ...event, pubkey: kp2.publicKeyHex })).toBe(false);
  });
});

// ===========================================================================
// 6. Micro-Signaling Server: Telegram Auth & Signaling Core
// ===========================================================================

describe('server/telegram-auth.ts — Telegram WebApp initData HMAC-SHA256', () => {
  const BOT_TOKEN = '7123456789:AAH_test_secret_bot_token_for_kadr';
  const NOW_SEC = 1_735_000_000;

  it('verifies valid Telegram.WebApp.initData signed via signTelegramInitData', () => {
    const initData = signTelegramInitData(
      {
        auth_date: String(NOW_SEC - 60),
        query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
        user: JSON.stringify({ id: 424242, username: 'kadr_dev', first_name: 'Kadr' }),
      },
      BOT_TOKEN
    );

    const result = verifyTelegramInitData(initData, BOT_TOKEN, {
      nowUnixSeconds: NOW_SEC,
      maxAgeSeconds: 3600,
    });
    expect(result).toEqual({
      valid: true,
      userId: 424242,
      username: 'kadr_dev',
      firstName: 'Kadr',
      authDate: NOW_SEC - 60,
    });
  });

  it('rejects tampered hash, tampered payload, expired auth_date replay, future auth_date, and wrong bot token', () => {
    const initData = signTelegramInitData(
      {
        auth_date: String(NOW_SEC - 120),
        user: JSON.stringify({ id: 1001, username: 'alice', first_name: 'Alice' }),
      },
      BOT_TOKEN
    );

    // 1. Tampered hash
    const params = new URLSearchParams(initData);
    const origHash = params.get('hash')!;
    const badHash = (origHash[0] === '0' ? '1' : '0') + origHash.slice(1);
    params.set('hash', badHash);
    expect(
      verifyTelegramInitData(params.toString(), BOT_TOKEN, { nowUnixSeconds: NOW_SEC }).valid
    ).toBe(false);

    // 2. Tampered user ID with original hash
    const tamperedUser = new URLSearchParams(initData);
    tamperedUser.set('user', JSON.stringify({ id: 9999, username: 'admin', first_name: 'Admin' }));
    expect(
      verifyTelegramInitData(tamperedUser.toString(), BOT_TOKEN, { nowUnixSeconds: NOW_SEC }).valid
    ).toBe(false);

    // 3. Expired auth_date replay (> maxAgeSeconds)
    const expiredInitData = signTelegramInitData(
      {
        auth_date: String(NOW_SEC - 7200),
        user: JSON.stringify({ id: 1001 }),
      },
      BOT_TOKEN
    );
    const expiredRes = verifyTelegramInitData(expiredInitData, BOT_TOKEN, {
      nowUnixSeconds: NOW_SEC,
      maxAgeSeconds: 3600,
    });
    expect(expiredRes.valid).toBe(false);
    expect(expiredRes.reason).toMatch(/expired/i);

    // 4. Future auth_date (> +300s skew)
    const futureInitData = signTelegramInitData(
      {
        auth_date: String(NOW_SEC + 600),
        user: JSON.stringify({ id: 1001 }),
      },
      BOT_TOKEN
    );
    expect(
      verifyTelegramInitData(futureInitData, BOT_TOKEN, { nowUnixSeconds: NOW_SEC }).valid
    ).toBe(false);

    // 5. Wrong bot token
    expect(
      verifyTelegramInitData(initData, '999999:WRONG_TOKEN', { nowUnixSeconds: NOW_SEC }).valid
    ).toBe(false);
  });
});

describe('server/signaling-core.ts — Topic Routing, Limits & Cleanup', () => {
  const BOT_TOKEN = '7123456789:AAH_test_secret_bot_token_for_kadr';
  const TOPIC_A = 'a'.repeat(64);
  const TOPIC_B = 'b'.repeat(64);

  it('routes join, unicast signal (with anti-spoof fromPeerId), broadcast, leave, and disconnect cleanup', () => {
    const core = createSignalingCore({
      maxPeersPerRoom: 5,
      maxPayloadBytes: 4096,
      telegramBotToken: BOT_TOKEN,
    });

    const sockA = createMockSocket('A');
    const sockB = createMockSocket('B');
    const sockC = createMockSocket('C');

    const validInitData = signTelegramInitData(
      {
        auth_date: String(Math.floor(Date.now() / 1000)),
        user: JSON.stringify({ id: 555111, username: 'alice' }),
      },
      BOT_TOKEN
    );

    // Peer A joins with valid Telegram initData
    core.handleMessage(
      sockA,
      JSON.stringify({
        type: 'join',
        roomId: 'room-1',
        topicId: TOPIC_A,
        peerId: 'peer-a',
        initDataRaw: validInitData,
      })
    );
    expect(sockA.sent[0]).toEqual({
      type: 'joined',
      roomId: 'room-1',
      peerId: 'peer-a',
      peers: [],
      telegramVerified: true,
      telegramUserId: 555111,
    });

    // Peer B joins with invalid initData -> still joins, telegramVerified: false
    core.handleMessage(
      sockB,
      JSON.stringify({
        type: 'join',
        roomId: 'room-1',
        topicId: TOPIC_A,
        peerId: 'peer-b',
        initDataRaw: 'auth_date=1&hash=' + '0'.repeat(64),
      })
    );
    expect(sockB.sent[0]).toEqual({
      type: 'joined',
      roomId: 'room-1',
      peerId: 'peer-b',
      peers: ['peer-a'],
      telegramVerified: false,
      telegramUserId: undefined,
    });
    expect(sockA.sent[1]).toEqual({
      type: 'peer-joined',
      roomId: 'room-1',
      peerId: 'peer-b',
      telegramVerified: false,
    });

    // Peer C tries to join room-1 with mismatched topicId -> TOPIC_MISMATCH
    core.handleMessage(
      sockC,
      JSON.stringify({
        type: 'join',
        roomId: 'room-1',
        topicId: TOPIC_B,
        peerId: 'peer-c',
      })
    );
    expect(sockC.sent[0]).toMatchObject({ type: 'error', code: 'TOPIC_MISMATCH' });

    // Peer C joins properly with TOPIC_A
    core.handleMessage(
      sockC,
      JSON.stringify({
        type: 'join',
        roomId: 'room-1',
        topicId: TOPIC_A,
        peerId: 'peer-c',
      })
    );
    expect(core.getRoomPeers('room-1')).toEqual(['peer-a', 'peer-b', 'peer-c']);
    expect(core.getStats()).toMatchObject({
      roomCount: 1,
      peerCount: 3,
      verifiedPeerCount: 1,
    });

    // Unicast signal A -> B (even if A tries to spoof fromPeerId='peer-c', server stamps 'peer-a')
    core.handleMessage(
      sockA,
      JSON.stringify({
        type: 'signal',
        roomId: 'room-1',
        fromPeerId: 'peer-c',
        toPeerId: 'peer-b',
        data: { sdp: 'encrypted-offer' },
      })
    );
    expect(sockB.sent.at(-1)).toEqual({
      type: 'signal',
      roomId: 'room-1',
      fromPeerId: 'peer-a',
      data: { sdp: 'encrypted-offer' },
    });
    // Peer C must NOT receive A->B unicast signal
    expect(sockC.sent.some((m) => m.type === 'signal')).toBe(false);

    // Broadcast from A -> delivered to B and C, NOT echoed to A
    const aSentBefore = sockA.sent.length;
    core.handleMessage(
      sockA,
      JSON.stringify({
        type: 'broadcast',
        roomId: 'room-1',
        fromPeerId: 'peer-a',
        data: { ct: 'e2ee-msg' },
      })
    );
    expect(sockA.sent.length).toBe(aSentBefore);
    expect(sockB.sent.at(-1)).toEqual({
      type: 'broadcast',
      roomId: 'room-1',
      fromPeerId: 'peer-a',
      data: { ct: 'e2ee-msg' },
    });
    expect(sockC.sent.at(-1)).toEqual({
      type: 'broadcast',
      roomId: 'room-1',
      fromPeerId: 'peer-a',
      data: { ct: 'e2ee-msg' },
    });

    // Explicit leave by B -> A and C receive peer-left
    core.handleMessage(
      sockB,
      JSON.stringify({ type: 'leave', roomId: 'room-1', peerId: 'peer-b' })
    );
    expect(core.getRoomPeers('room-1')).toEqual(['peer-a', 'peer-c']);
    expect(sockA.sent.at(-1)).toEqual({
      type: 'peer-left',
      roomId: 'room-1',
      peerId: 'peer-b',
    });

    // Disconnect A and C -> room is cleaned up completely
    core.handleDisconnect(sockA);
    expect(sockC.sent.at(-1)).toEqual({
      type: 'peer-left',
      roomId: 'room-1',
      peerId: 'peer-a',
    });
    core.handleDisconnect(sockC);
    expect(core.getStats()).toMatchObject({ roomCount: 0, peerCount: 0, verifiedPeerCount: 0 });
  });

  it('enforces maxPeersPerRoom, maxPayloadBytes, NOT_JOINED, ping/pong, and idle pruning', () => {
    const core = createSignalingCore({
      maxPeersPerRoom: 2,
      maxPayloadBytes: 256,
    });

    const s1 = createMockSocket('1');
    const s2 = createMockSocket('2');
    const s3 = createMockSocket('3');

    // Sending signal before join -> NOT_JOINED
    core.handleMessage(
      s1,
      JSON.stringify({
        type: 'signal',
        roomId: 'room-cap',
        fromPeerId: 'p1',
        toPeerId: 'p2',
        data: {},
      })
    );
    expect(s1.sent.at(-1)).toMatchObject({ type: 'error', code: 'NOT_JOINED' });

    // Oversized payload -> PAYLOAD_TOO_LARGE
    core.handleMessage(
      s1,
      JSON.stringify({
        type: 'broadcast',
        roomId: 'room-cap',
        fromPeerId: 'p1',
        data: 'x'.repeat(300),
      })
    );
    expect(s1.sent.at(-1)).toMatchObject({ type: 'error', code: 'PAYLOAD_TOO_LARGE' });

    // Ping -> Pong
    core.handleMessage(s1, JSON.stringify({ type: 'ping', ts: 12345 }));
    expect(s1.sent.at(-1)).toMatchObject({ type: 'pong', ts: 12345 });

    // Fill room to capacity (2)
    core.handleMessage(
      s1,
      JSON.stringify({ type: 'join', roomId: 'room-cap', topicId: TOPIC_A, peerId: 'peer-1' })
    );
    core.handleMessage(
      s2,
      JSON.stringify({ type: 'join', roomId: 'room-cap', topicId: TOPIC_A, peerId: 'peer-2' })
    );

    // 3rd peer rejected with ROOM_FULL
    core.handleMessage(
      s3,
      JSON.stringify({ type: 'join', roomId: 'room-cap', topicId: TOPIC_A, peerId: 'peer-3' })
    );
    expect(s3.sent.at(-1)).toMatchObject({ type: 'error', code: 'ROOM_FULL' });
    expect(core.getRoomPeers('room-cap')).toEqual(['peer-1', 'peer-2']);

    // Idle peer pruning closes sockets and empties room
    const pruned = core.pruneIdlePeers(1_000, Date.now() + 5_000);
    expect(pruned).toBe(2);
    expect(s1.closedCode).toBe(4000);
    expect(s2.closedCode).toBe(4000);
    expect(core.getStats().roomCount).toBe(0);
  });
});
