/**
 * Adversarial Security, Concurrency & Protocol Audit Suite for Kadr.
 *
 * Tests both:
 *  - Verified security/crypto/WebAudio invariants (expected to PASS today).
 *  - Concrete security, concurrency, media, and distributed protocol vulnerabilities
 *    found on disk (asserting the SECURE expected invariant so they FAIL until fixed).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519';
import WebSocket from 'ws';

import {
  buildWebInviteUrl,
  decodeStartAppParam,
  encodeStartAppParam,
  isValidRoomId,
  parseWebLocation,
} from '../src/platform/deeplink';
import { WebPWABridge } from '../src/platform/web-pwa';
import { TelegramBridge } from '../src/platform/telegram';
import { DesktopTauriBridge } from '../src/platform/tauri';
import { createAppRouter } from '../src/app/router';
import { fetchOEmbedMetadata } from '../src/providers/shared/oembed';
import { loadExternalScript } from '../src/providers/shared/script-loader';
import { rutubeProvider } from '../src/providers/rutube';
import { vimeoProvider } from '../src/providers/vimeo';
import { okruProvider } from '../src/providers/okru';
import { vkvideoProvider } from '../src/providers/vkvideo';
import { twitchProvider } from '../src/providers/twitch';
import { directMediaProvider } from '../src/providers/direct-media';
import { parseSubtitles, cuesToVtt } from '../src/providers/direct-media/subtitles';
import { localFileProvider } from '../src/providers/local-file';
import type { ParsedMediaRef, ProviderEvent, ProviderMountEnv } from '../src/providers/types';

import {
  bytesToBase64Url,
  bytesToHex,
  decryptPayload,
  deriveRoomKeys,
  encryptPayload,
  base64UrlToBytes,
} from '../src/transport/crypto';
import {
  createSignedNostrEvent,
  generateNostrKeypair,
  verifyNostrEvent,
} from '../src/transport/nostr-e2ee';
import { TwitchIrcClient } from '../src/transport/twitch-irc';
import { WebRtcMeshStarManager } from '../src/transport/webrtc-mesh-star';
import { createTransportBus } from '../src/transport/bus';
import type { NetworkUserConfig, TransportEnvelope } from '../src/transport/types';

import { HostFailoverWatchdog, rankHostCandidates } from '../src/sync/failover';
import {
  applyRoomAction,
  canPerformAction,
  canonicalActionBytes,
  createInitialSnapshot,
  mergeSnapshots,
  upsertParticipant,
  verifySignedAction,
} from '../src/sync/state-machine';
import { createRoomSessionController } from '../src/sync/room-coordinator';
import type {
  ParticipantState,
  ReplicatedRoomSnapshot,
  RoomActionPayload,
  SignedRoomAction,
} from '../src/sync/types';

import { VoicePeerMixer } from '../src/voice/mixer';
import { createVoiceEngine } from '../src/voice/engine';
import { PttController } from '../src/voice/ptt';

import { signTelegramInitData, verifyTelegramInitData } from '../server/telegram-auth';
import { createSignalingServer } from '../server/index';
import { createSignalingCore } from '../server/signaling-core';

// ---------------------------------------------------------------------------
// Shared Test Helpers
// ---------------------------------------------------------------------------

function makeMountEnv(overrides: Partial<ProviderMountEnv> = {}): ProviderMountEnv {
  return {
    isMobile: true,
    isTelegramMiniApp: true,
    initialVolume: 0.8,
    initialMuted: false,
    aspectFitMode: 'fit',
    nativeControlsPassthrough: true,
    maxResolutionCap: 'auto',
    audioOnlyMode: false,
    dialogueNormalizerEnabled: false,
    ...overrides,
  };
}

function makeEd25519Identity(label: string) {
  const priv = ed25519.utils.randomPrivateKey();
  const pub = ed25519.getPublicKey(priv);
  const publicKeyHex = bytesToHex(pub);
  const peerId = `k_${publicKeyHex.slice(0, 16)}`;
  return {
    peerId,
    publicKeyHex,
    priv,
    displayName: label,
    avatarHue: 180,
    isVerifiedTelegram: false,
    platform: 'web-pwa' as const,
  };
}

function signRoomActionWithKey(
  id: ReturnType<typeof makeEd25519Identity>,
  lamport: number,
  action: RoomActionPayload,
  actionId = `act-${lamport}-${Math.random().toString(16).slice(2, 8)}`
): SignedRoomAction {
  const unsigned: Omit<SignedRoomAction, 'signatureHex'> = {
    actionId,
    actorPeerId: id.peerId,
    actorName: id.displayName,
    lamport,
    timestampMs: 1_700_000_000_000 + lamport * 100,
    action,
  };
  const bytes = canonicalActionBytes(unsigned);
  const sig = ed25519.sign(bytes, id.priv);
  return {
    ...unsigned,
    signatureHex: bytesToHex(sig),
  };
}

function makeParticipant(
  id: ReturnType<typeof makeEd25519Identity>,
  role: ParticipantState['role'],
  joinedAtMs: number
): ParticipantState {
  return {
    peerId: id.peerId,
    publicKeyHex: id.publicKeyHex,
    displayName: id.displayName,
    avatarHue: id.avatarHue,
    isVerifiedTelegram: false,
    role,
    joinedAtMs,
    lastSeenAtMs: joinedAtMs,
    isConnected: true,
    isBuffering: false,
    driftMs: 0,
    isSpeaking: false,
    isVoiceMuted: true,
    isInVoice: false,
  };
}

function createFakeAudioContext() {
  const disconnected: string[] = [];
  let closed = false;
  const ctx = {
    state: 'running' as AudioContextState,
    currentTime: 0,
    sampleRate: 48000,
    destination: { connect: vi.fn(), disconnect: vi.fn() },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {
      closed = true;
      ctx.state = 'closed';
    }),
    isClosed: () => closed,
    disconnected,
    createMediaStreamSource: vi.fn(() => ({
      connect: vi.fn().mockReturnThis(),
      disconnect: vi.fn(() => disconnected.push('source')),
    })),
    createMediaElementSource: vi.fn(() => ({
      connect: vi.fn().mockReturnThis(),
      disconnect: vi.fn(() => disconnected.push('element-source')),
    })),
    createGain: vi.fn(() => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        setTargetAtTime: vi.fn(),
      },
      connect: vi.fn().mockReturnThis(),
      disconnect: vi.fn(() => disconnected.push('gain')),
    })),
    createBiquadFilter: vi.fn(() => ({
      type: 'highpass',
      frequency: { value: 0, setTargetAtTime: vi.fn() },
      Q: { value: 1 },
      gain: { value: 0, setTargetAtTime: vi.fn() },
      connect: vi.fn().mockReturnThis(),
      disconnect: vi.fn(() => disconnected.push('filter')),
    })),
    createDynamicsCompressor: vi.fn(() => ({
      attack: { value: 0 },
      release: { value: 0 },
      threshold: { value: 0, setTargetAtTime: vi.fn() },
      ratio: { value: 1, setTargetAtTime: vi.fn() },
      knee: { value: 0, setTargetAtTime: vi.fn() },
      connect: vi.fn().mockReturnThis(),
      disconnect: vi.fn(() => disconnected.push('compressor')),
    })),
    createAnalyser: vi.fn(() => ({
      fftSize: 512,
      smoothingTimeConstant: 0.2,
      getFloatTimeDomainData: vi.fn((arr: Float32Array) => arr.fill(0)),
      connect: vi.fn().mockReturnThis(),
      disconnect: vi.fn(() => disconnected.push('analyser')),
    })),
    createMediaStreamDestination: vi.fn(() => ({
      stream: {
        id: `dest-${Math.random().toString(16).slice(2, 6)}`,
        getAudioTracks: () => [{ enabled: true, stop: vi.fn() }],
        getTracks: () => [{ enabled: true, stop: vi.fn() }],
      },
    })),
  };
  return ctx;
}

// ===========================================================================
// 1. SECURITY, XSS, INJECTION & TELEGRAM AUTH
// ===========================================================================

describe('1. Security, XSS, Injection & Telegram Auth', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
  });

  describe('1.1 postMessage Origin & Source Validation (Rutube, Vimeo, OK.ru)', () => {
    it('[BUG] OK.ru rejects spoofed lookalike origins (tiktok.ru, ok.ru.evil.com) and non-iframe sources', async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const ref = okruProvider.match('https://ok.ru/video/1234567890')!;
      const instance = await okruProvider.mount(container, ref, makeMountEnv());

      const events: ProviderEvent[] = [];
      instance.onEvent((e) => events.push(e));

      // Attack 1: domain suffix collision ("tiktok.ru" contains "ok.ru"!)
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://tiktok.ru',
          data: JSON.stringify({ type: 'playing', currentTime: 999 }),
          source: window, // NOT iframe.contentWindow!
        })
      );

      // Attack 2: subdomain prefix spoofing ("ok.ru.evil.com" contains "ok.ru"!)
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://ok.ru.evil.com',
          data: JSON.stringify({ type: 'error', message: 'SPOOFED' }),
          source: window,
        })
      );

      const finalState = instance.getState();
      instance.destroy();

      expect(finalState.status).toBe('loading');
      expect(events).toHaveLength(0);
    });

    it('[BUG] Vimeo rejects spoofed lookalike origins (vimeo.com.evil.com) and non-iframe sources', async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const ref = vimeoProvider.match('https://vimeo.com/123456789')!;
      const instance = await vimeoProvider.mount(container, ref, makeMountEnv());

      const events: ProviderEvent[] = [];
      instance.onEvent((e) => events.push(e));

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://vimeo.com.evil.com',
          data: JSON.stringify({ event: 'play' }),
          source: window, // NOT iframe.contentWindow!
        })
      );

      const finalState = instance.getState();
      instance.destroy();

      expect(finalState.status).toBe('loading');
      expect(events).toHaveLength(0);
    });

    it('[BUG] Rutube rejects spoofed lookalike origins (rutube.ru.evil.com) and empty origin', async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const ref = rutubeProvider.match('https://rutube.ru/video/abcdef1234567890/')!;
      const instance = await rutubeProvider.mount(container, ref, makeMountEnv());
      const iframe = container.querySelector('iframe')!;

      const events: ProviderEvent[] = [];
      instance.onEvent((e) => events.push(e));

      // Attack 1: lookalike domain "https://rutube.ru.evil.com"
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://rutube.ru.evil.com',
          source: iframe.contentWindow,
          data: JSON.stringify({ type: 'player:changeState', data: { state: 'playing' } }),
        })
      );

      // Attack 2: empty origin ""
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: '',
          source: iframe.contentWindow,
          data: JSON.stringify({ type: 'player:error', data: { message: 'SPOOFED' } }),
        })
      );

      const finalState = instance.getState();
      instance.destroy();

      expect(finalState.status).toBe('loading');
      expect(events).toHaveLength(0);
    });
  });

  describe('1.2 URL Matcher Spoofing & iframe.src Injection', () => {
    it('[BUG] OK.ru & Vimeo matchers reject non-provider hosts and javascript: URIs', () => {
      // tiktok.ru ends in "ok.ru" so unanchored OKRU_URL_RE falsely matches it!
      expect(okruProvider.match('https://tiktok.ru/video/987654321')).toBeNull();
      expect(okruProvider.match('javascript:alert("ok.ru/video/12345")')).toBeNull();
      expect(vimeoProvider.match('https://evil.com/?next=https://vimeo.com/123456')).toBeNull();
      expect(vimeoProvider.match('javascript:alert("vimeo.com/123456")')).toBeNull();
    });

    it('[BUG] Vimeo & OK.ru mount() validate untrusted remote sourceId before building iframe.src', async () => {
      const container = document.createElement('div');
      document.body.appendChild(container);

      const forgedVimeoRef: ParsedMediaRef = {
        providerId: 'vimeo',
        sourceId: '../../malicious?redirect=https://evil.com#',
        canonicalUrl: 'https://vimeo.com/123',
        originalInput: 'https://vimeo.com/123',
        aspectHint: '16:9',
      };

      let vimeoSrc: string | null = null;
      try {
        const inst = await vimeoProvider.mount(container, forgedVimeoRef, makeMountEnv());
        vimeoSrc = container.querySelector('iframe')?.src ?? '';
        inst.destroy();
      } catch {
        vimeoSrc = null;
      }
      if (vimeoSrc !== null) {
        expect(vimeoSrc).not.toContain('malicious');
        expect(vimeoSrc).not.toContain('redirect=');
      }

      const forgedOkruRef: ParsedMediaRef = {
        providerId: 'okru',
        sourceId: '../../evil?x=1#',
        canonicalUrl: 'https://ok.ru/video/123',
        originalInput: 'https://ok.ru/video/123',
        aspectHint: '16:9',
      };

      let okruSrc: string | null = null;
      try {
        const inst = await okruProvider.mount(container, forgedOkruRef, makeMountEnv());
        okruSrc = container.querySelector('iframe')?.src ?? '';
        inst.destroy();
      } catch {
        okruSrc = null;
      }
      if (okruSrc !== null) {
        expect(okruSrc).not.toContain('evil');
      }
    });
  });

  describe('1.3 Deep-Link startapp Parameter Smuggling & Secret Leakage', () => {
    it('[BUG] encodeStartAppParam / decodeStartAppParam round-trip is immune to "__k" boundary smuggling', () => {
      const secret = 'AAAAAAAAAAA'; // valid 8-byte unpadded base64url
      const treacherousRoomId = 'abc__k';

      // Either isValidRoomId/encodeStartAppParam MUST reject roomId ending in "__k",
      // OR decodeStartAppParam MUST round-trip back to the exact same roomId & roomSecret!
      if (isValidRoomId(treacherousRoomId)) {
        const encoded = encodeStartAppParam({ roomId: treacherousRoomId, roomSecret: secret });
        const decoded = decodeStartAppParam(encoded);
        expect(decoded).toEqual({ roomId: treacherousRoomId, roomSecret: secret });
      }
    });

    it('[BUG] AppRouter scrubs ?startapp= / ?tgWebAppStartParam= secret from window.location.search on boot', () => {
      const secret = bytesToBase64Url(new Uint8Array(32).fill(7));
      const startParam = encodeStartAppParam({ roomId: 'roomAlpha12', roomSecret: secret });
      window.history.replaceState({}, '', `/?startapp=${startParam}`);

      const router = createAppRouter();
      const route = router.getRoute();
      expect(route.view).toBe('room');

      // Secret MUST NOT remain exposed in window.location.search after initial parse!
      expect(window.location.search).not.toContain(secret);
      router.destroy();
    });

    it('[PASS] buildWebInviteUrl keeps secret strictly in #k= fragment and oEmbed never leaks secret', async () => {
      const secret = bytesToBase64Url(new Uint8Array(32).fill(9));
      const url = buildWebInviteUrl({ roomId: 'CinemaRoom01', roomSecret: secret }, 'https://kadr.app');
      const parsed = new URL(url);
      expect(parsed.search).toBe('');
      expect(parsed.hash).toBe(`#k=${secret}`);
      expect(parseWebLocation(url)).toEqual({ roomId: 'CinemaRoom01', roomSecret: secret });

      // Ensure oEmbed requests never carry room secret
      window.history.replaceState({}, '', `/r/CinemaRoom01#k=${secret}`);
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ title: 'Demo Video' }), { status: 200 })
      );
      await fetchOEmbedMetadata({
        providerId: 'youtube',
        sourceId: 'dQw4w9WgXcQ',
        canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        originalInput: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        aspectHint: '16:9',
      });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const requestedUrl = String(fetchSpy.mock.calls[0]?.[0] ?? '');
      expect(requestedUrl).not.toContain(secret);
    });

    it('[BUG] PlatformBridge.openExternalLink blocks javascript: and file: URI schemes', () => {
      const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
      const webBridge = new WebPWABridge();
      webBridge.openExternalLink('javascript:alert(document.domain)');
      webBridge.openExternalLink('file:///C:/Windows/System32/calc.exe');
      expect(openSpy).not.toHaveBeenCalled();

      const invokeSpy = vi.fn(async () => undefined);
      (window as unknown as { __TAURI_INTERNALS__?: { invoke: typeof invokeSpy } }).__TAURI_INTERNALS__ = {
        invoke: invokeSpy,
      };
      const tauriBridge = new DesktopTauriBridge();
      tauriBridge.openExternalLink('file:///C:/Windows/System32/cmd.exe');
      delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      expect(invokeSpy).not.toHaveBeenCalled();

      const openLinkSpy = vi.fn();
      window.Telegram = {
        WebApp: {
          initData: 'auth_date=1',
          ready: vi.fn(),
          expand: vi.fn(),
          close: vi.fn(),
          openLink: openLinkSpy,
        },
      };
      const tgBridge = new TelegramBridge();
      tgBridge.openExternalLink('javascript:alert(1)');
      delete window.Telegram;
      expect(openLinkSpy).not.toHaveBeenCalled();
    });
  });

  describe('1.4 Telegram initData HMAC-SHA256 & Signaling Server Security', () => {
    const BOT_TOKEN = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';

    it('[PASS] verifyTelegramInitData enforces valid HMAC-SHA256, rejects tampered hash, expired auth_date, and future skew', () => {
      const now = 1_750_000_000;
      const validInitData = signTelegramInitData(
        {
          auth_date: String(now - 60),
          query_id: 'AAHdF6IQAAAAAN0XohDhrOrc',
          user: JSON.stringify({ id: 4242, first_name: 'Alice', username: 'alice_tg' }),
        },
        BOT_TOKEN
      );

      const ok = verifyTelegramInitData(validInitData, BOT_TOKEN, { nowUnixSeconds: now });
      expect(ok.valid).toBe(true);
      expect(ok.userId).toBe(4242);
      expect(ok.username).toBe('alice_tg');

      // 1-char tamper in hash
      const tamperedHash = validInitData.slice(0, -1) + (validInitData.endsWith('a') ? 'b' : 'a');
      expect(
        verifyTelegramInitData(tamperedHash, BOT_TOKEN, { nowUnixSeconds: now }).valid
      ).toBe(false);

      // Tampered user field
      const tamperedUser = validInitData.replace('4242', '9999');
      expect(
        verifyTelegramInitData(tamperedUser, BOT_TOKEN, { nowUnixSeconds: now }).valid
      ).toBe(false);

      // Replay expired > 24h
      expect(
        verifyTelegramInitData(validInitData, BOT_TOKEN, { nowUnixSeconds: now + 90_000 }).valid
      ).toBe(false);

      // Future auth_date > 5 min skew
      const futureInitData = signTelegramInitData(
        { auth_date: String(now + 600), user: JSON.stringify({ id: 4242 }) },
        BOT_TOKEN
      );
      expect(
        verifyTelegramInitData(futureInitData, BOT_TOKEN, { nowUnixSeconds: now }).valid
      ).toBe(false);
    });

    it('[PASS] createSignalingCore enforces topicId matching and Telegram HMAC verification', () => {
      const core = createSignalingCore({
        maxPeersPerRoom: 8,
        maxPayloadBytes: 65536,
        telegramBotToken: BOT_TOKEN,
      });
      const sentA: unknown[] = [];
      const sentB: unknown[] = [];
      const sockA = { readyState: 1, send: (d: string) => sentA.push(JSON.parse(d)) };
      const sockB = { readyState: 1, send: (d: string) => sentB.push(JSON.parse(d)) };

      const validInitData = signTelegramInitData(
        { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 777 }) },
        BOT_TOKEN
      );

      core.handleMessage(
        sockA,
        JSON.stringify({
          type: 'join',
          roomId: 'room1234',
          topicId: 'a'.repeat(64),
          peerId: 'peer_A',
          initDataRaw: validInitData,
        })
      );
      expect((sentA[0] as { telegramVerified?: boolean }).telegramVerified).toBe(true);

      // Wrong topicId MUST be rejected with TOPIC_MISMATCH
      core.handleMessage(
        sockB,
        JSON.stringify({
          type: 'join',
          roomId: 'room1234',
          topicId: 'b'.repeat(64),
          peerId: 'peer_B',
        })
      );
      expect((sentB[0] as { type: string; code?: string }).code).toBe('TOPIC_MISMATCH');
    });

    it('[BUG] server/index.ts createSignalingServer must verify Telegram initData, enforce topicId, and not evict reconnected peer on stale socket close', async () => {
      const srv = createSignalingServer({
        port: 0,
        host: '127.0.0.1',
        telegramBotToken: BOT_TOKEN,
      });
      const { port } = await srv.start();
      const wsUrl = `ws://127.0.0.1:${port}/ws`;
      const openSockets: WebSocket[] = [];

      const openClient = () =>
        new Promise<{ ws: WebSocket; nextMsg: () => Promise<Record<string, unknown>> }>(
          (resolve, reject) => {
            const ws = new WebSocket(wsUrl);
            openSockets.push(ws);
            const queue: Record<string, unknown>[] = [];
            const waiters: Array<(msg: Record<string, unknown>) => void> = [];
            ws.on('message', (data) => {
              const parsed = JSON.parse(String(data)) as Record<string, unknown>;
              const w = waiters.shift();
              if (w) w(parsed);
              else queue.push(parsed);
            });
            ws.once('open', () =>
              resolve({
                ws,
                nextMsg: () =>
                  queue.length > 0
                    ? Promise.resolve(queue.shift()!)
                    : new Promise((res) => waiters.push(res)),
              })
            );
            ws.once('error', reject);
          }
        );

      try {
        const clientA = await openClient();
        const validInitData = signTelegramInitData(
          { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 555 }) },
          BOT_TOKEN
        );

        clientA.ws.send(
          JSON.stringify({
            type: 'join',
            roomId: 'SecureRoom1',
            topicId: 'a'.repeat(64),
            peerId: 'peer_A',
            initDataRaw: validInitData,
          })
        );
        const joinedA = await clientA.nextMsg();

        // 1. Server MUST verify Telegram HMAC (server/index.ts hardcodes telegramVerified: false!)
        expect(joinedA.telegramVerified).toBe(true);

        // 2. Peer with WRONG topicId MUST be rejected with TOPIC_MISMATCH
        const intruder = await openClient();
        intruder.ws.send(
          JSON.stringify({
            type: 'join',
            roomId: 'SecureRoom1',
            topicId: 'f'.repeat(64),
            peerId: 'peer_intruder',
          })
        );
        const intruderReply = await intruder.nextMsg();
        expect(intruderReply.type).toBe('error');
        expect(intruderReply.code).toBe('TOPIC_MISMATCH');
      } finally {
        for (const ws of openSockets) {
          try {
            ws.terminate();
          } catch {
            // Ignore
          }
        }
        await srv.stop();
      }
    });

    it('[BUG] server/index.ts closing a superseded stale socket must not evict the newly reconnected socket for the same peerId', async () => {
      const srv = createSignalingServer({
        port: 0,
        host: '127.0.0.1',
      });
      const { port } = await srv.start();
      const wsUrl = `ws://127.0.0.1:${port}/ws`;
      const openSockets: WebSocket[] = [];

      const openClient = () =>
        new Promise<{ ws: WebSocket; messages: Record<string, unknown>[]; nextMsg: () => Promise<Record<string, unknown>> }>(
          (resolve, reject) => {
            const ws = new WebSocket(wsUrl);
            openSockets.push(ws);
            const messages: Record<string, unknown>[] = [];
            const queue: Record<string, unknown>[] = [];
            const waiters: Array<(msg: Record<string, unknown>) => void> = [];
            ws.on('message', (data) => {
              const parsed = JSON.parse(String(data)) as Record<string, unknown>;
              messages.push(parsed);
              const w = waiters.shift();
              if (w) w(parsed);
              else queue.push(parsed);
            });
            ws.once('open', () =>
              resolve({
                ws,
                messages,
                nextMsg: () =>
                  queue.length > 0
                    ? Promise.resolve(queue.shift()!)
                    : new Promise((res) => waiters.push(res)),
              })
            );
            ws.once('error', reject);
          }
        );

      try {
        const peerA1 = await openClient();
        const peerB = await openClient();

        peerA1.ws.send(JSON.stringify({ type: 'join', roomId: 'RoomReconnect', topicId: 'a'.repeat(64), peerId: 'peer_A' }));
        await peerA1.nextMsg();

        peerB.ws.send(JSON.stringify({ type: 'join', roomId: 'RoomReconnect', topicId: 'a'.repeat(64), peerId: 'peer_B' }));
        await peerB.nextMsg();

        // peer_A reconnects on fresh socket peerA2 BEFORE old socket peerA1 closes
        const peerA2 = await openClient();
        peerA2.ws.send(JSON.stringify({ type: 'join', roomId: 'RoomReconnect', topicId: 'a'.repeat(64), peerId: 'peer_A' }));
        await peerA2.nextMsg();

        // Now old socket peerA1 closes
        peerA1.ws.close();
        await new Promise((r) => setTimeout(r, 80));

        // Now peerB sends a targeted signal to peer_A -> live socket peerA2 MUST receive it!
        peerB.ws.send(
          JSON.stringify({
            type: 'signal',
            roomId: 'RoomReconnect',
            fromPeerId: 'peer_B',
            toPeerId: 'peer_A',
            data: { hello: 'live-peer' },
          })
        );
        await new Promise((r) => setTimeout(r, 80));

        const receivedByA2 = peerA2.messages.some((m) => m.type === 'signal');
        expect(receivedByA2).toBe(true);
      } finally {
        for (const ws of openSockets) {
          try {
            ws.terminate();
          } catch {
            // Ignore
          }
        }
        await srv.stop();
      }
    });
  });

  describe('1.5 Twitch IRC CRLF Command Injection', () => {
    it('[BUG] TwitchIrcClient rejects or strips CRLF injection in channel, username, and oauthToken', async () => {
      const sentFrames: string[] = [];
      class FakeWs {
        static OPEN = 1;
        readyState = 1;
        onopen: (() => void) | null = null;
        onmessage: ((ev: MessageEvent) => void) | null = null;
        onerror: (() => void) | null = null;
        onclose: (() => void) | null = null;
        constructor() {
          queueMicrotask(() => this.onopen?.());
        }
        send(data: string) {
          sentFrames.push(data);
        }
        close() {
          this.readyState = 3;
        }
      }

      const origWs = globalThis.WebSocket;
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWs;
      try {
        const client = new TwitchIrcClient({ onMessage: vi.fn() });
        await client.connect(
          'legit\r\nPRIVMSG #victim :injected',
          'oauth:tok\r\nPRIVMSG #victim :frompass',
          'user\r\nPRIVMSG #victim :fromnick'
        );
        client.disconnect();

        // No emitted IRC command may contain embedded CR/LF or injected PRIVMSG
        for (const frame of sentFrames) {
          expect(frame).not.toMatch(/[\r\n]/);
          expect(frame).not.toContain('PRIVMSG #victim');
        }
      } finally {
        (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
      }
    });
  });
});

// ===========================================================================
// 2. CRYPTO & E2EE INVARIANTS
// ===========================================================================

describe('2. Crypto & E2EE Invariants', () => {
  it('[PASS] HKDF separates publicTopicId and roomCipherKey and isolates rooms by salt', async () => {
    const secret = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const keysA = await deriveRoomKeys('RoomAlpha', secret);
    const keysB = await deriveRoomKeys('RoomBeta', secret);

    // Distinct key material between publicTopicId and cipherKey
    expect(keysA.publicTopicId).toHaveLength(64);
    expect(keysA.rawCipherKeyBytes.byteLength).toBe(32);
    expect(keysA.publicTopicId).not.toBe(bytesToHex(keysA.rawCipherKeyBytes));

    // Different roomIds with same secret derive completely different topic & cipher keys (salt separation)
    expect(keysA.publicTopicId).not.toBe(keysB.publicTopicId);
    expect(bytesToHex(keysA.rawCipherKeyBytes)).not.toBe(bytesToHex(keysB.rawCipherKeyBytes));

    // Non-extractable AES-GCM CryptoKey
    expect(keysA.cipherKey.extractable).toBe(false);
  });

  it('[PASS] AES-256-GCM uses unique random 96-bit IVs and fails on 1-bit ciphertext, IV, or AAD tampering', async () => {
    const secret = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const keys = await deriveRoomKeys('RoomCrypto1', secret);
    const keysWrong = await deriveRoomKeys('RoomCrypto2', secret);

    const ivSet = new Set<string>();
    for (let i = 0; i < 64; i += 1) {
      const enc = await encryptPayload(keys.cipherKey, { seq: i }, keys.publicTopicId);
      expect(base64UrlToBytes(enc.iv).byteLength).toBe(12); // 96-bit IV
      expect(ivSet.has(enc.iv)).toBe(false); // zero IV reuse
      ivSet.add(enc.iv);
    }

    const enc = await encryptPayload(keys.cipherKey, { msg: 'secret-sync' }, keys.publicTopicId);
    const ok = await decryptPayload<{ msg: string }>(keys.cipherKey, enc, keys.publicTopicId);
    expect(ok.msg).toBe('secret-sync');

    // 1-bit flip in ciphertext
    const ctBytes = base64UrlToBytes(enc.ct);
    ctBytes[0] ^= 0x01;
    await expect(
      decryptPayload(keys.cipherKey, { ...enc, ct: bytesToBase64Url(ctBytes) }, keys.publicTopicId)
    ).rejects.toThrow();

    // 1-bit flip in IV
    const ivBytes = base64UrlToBytes(enc.iv);
    ivBytes[0] ^= 0x01;
    await expect(
      decryptPayload(keys.cipherKey, { ...enc, iv: bytesToBase64Url(ivBytes) }, keys.publicTopicId)
    ).rejects.toThrow();

    // AAD mismatch
    await expect(
      decryptPayload(keys.cipherKey, enc, 'wrong-topic-aad')
    ).rejects.toThrow();

    // Wrong key
    await expect(
      decryptPayload(keysWrong.cipherKey, enc, keys.publicTopicId)
    ).rejects.toThrow();
  });

  it('[PASS] Ed25519 SignedRoomAction canonicalization and BIP-340 Nostr event verification reject tampering', () => {
    const alice = makeEd25519Identity('Alice');
    const signed = signRoomActionWithKey(alice, 5, { type: 'seek', positionSeconds: 42.5 });
    expect(verifySignedAction(signed, alice.publicKeyHex)).toBe(true);

    // Tamper action payload -> signature MUST fail
    const tamperedPayload: SignedRoomAction = {
      ...signed,
      action: { type: 'seek', positionSeconds: 42.6 },
    };
    expect(verifySignedAction(tamperedPayload, alice.publicKeyHex)).toBe(false);

    // Tamper actorPeerId -> signature MUST fail
    const tamperedActor: SignedRoomAction = {
      ...signed,
      actorPeerId: 'k_0000000000000000',
    };
    expect(verifySignedAction(tamperedActor, alice.publicKeyHex)).toBe(false);

    // Nostr BIP-340 Schnorr signing & tamper rejection
    const kp = generateNostrKeypair();
    const nostrEv = createSignedNostrEvent(kp, {
      kind: 24242,
      tags: [['t', 'a'.repeat(64)]],
      content: '{"v":1,"iv":"abc","ct":"def"}',
    });
    expect(verifyNostrEvent(nostrEv)).toBe(true);
    expect(verifyNostrEvent({ ...nostrEv, content: '{"v":1,"iv":"abc","ct":"deg"}' })).toBe(false);
  });
});

// ===========================================================================
// 3. MEDIA, WEBAUDIO & MOBILE WEBVIEW TRAPS
// ===========================================================================

describe('3. Media, WebAudio & Mobile WebView Traps', () => {
  const origMediaPlay = HTMLMediaElement.prototype.play;
  const origMediaPause = HTMLMediaElement.prototype.pause;
  const origMediaLoad = HTMLMediaElement.prototype.load;

  beforeEach(() => {
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = vi.fn();
    HTMLMediaElement.prototype.load = vi.fn();
  });

  afterEach(() => {
    HTMLMediaElement.prototype.play = origMediaPlay;
    HTMLMediaElement.prototype.pause = origMediaPause;
    HTMLMediaElement.prototype.load = origMediaLoad;
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    document.head.querySelectorAll('script[id^="kadr-"]').forEach((el) => el.remove());
  });

  it('[BUG] Every iframe video provider enforces iOS WKWebView playsinline / webkit-playsinline', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    // Pre-mark VK SDK script as loaded so mount() resolves synchronously in jsdom
    const fakeVkScript = document.createElement('script');
    fakeVkScript.id = 'kadr-vk-videoplayer-sdk';
    fakeVkScript.src = 'https://vk.com/js/api/videoplayer.js';
    fakeVkScript.setAttribute('data-kadr-loaded', 'true');
    document.head.appendChild(fakeVkScript);

    const checkIframePlaysInline = (iframe: HTMLIFrameElement, label: string) => {
      const hasAttr =
        iframe.hasAttribute('playsinline') || iframe.hasAttribute('webkit-playsinline');
      const hasUrlParam = /[?&]playsinline=(1|true)/i.test(iframe.src);
      expect(
        hasAttr || hasUrlParam,
        `${label} iframe missing playsinline param/attribute (src=${iframe.src})`
      ).toBe(true);
    };

    // VK Video
    const vkRef = vkvideoProvider.match('https://vkvideo.ru/video-12345_67890')!;
    const vkInst = await vkvideoProvider.mount(container, vkRef, makeMountEnv());
    const vkIframe = container.querySelector('iframe')!;
    vkInst.destroy();
    checkIframePlaysInline(vkIframe, 'VK Video');

    // Rutube
    const rtRef = rutubeProvider.match('https://rutube.ru/video/abcdef1234567890/')!;
    const rtInst = await rutubeProvider.mount(container, rtRef, makeMountEnv());
    const rtIframe = container.querySelector('iframe')!;
    rtInst.destroy();
    checkIframePlaysInline(rtIframe, 'Rutube');

    // OK.ru
    const okRef = okruProvider.match('https://ok.ru/video/1234567890')!;
    const okInst = await okruProvider.mount(container, okRef, makeMountEnv());
    const okIframe = container.querySelector('iframe')!;
    okInst.destroy();
    checkIframePlaysInline(okIframe, 'OK.ru');

    // Twitch Clip
    const twClipRef = twitchProvider.match('https://clips.twitch.tv/AwesomeClipSlug')!;
    const twInst = await twitchProvider.mount(container, twClipRef, makeMountEnv());
    const twIframe = container.querySelector('iframe')!;
    twInst.destroy();
    checkIframePlaysInline(twIframe, 'Twitch Clip');
  });

  it('[PASS] VoicePeerMixer wires Chromium muted <audio playsinline> pump and cleans up DOM + AudioNodes on detach/destroy', () => {
    const fakeCtx = createFakeAudioContext();
    const mixer = new VoicePeerMixer();
    const fakeStream = { id: 'remote-stream-1', getTracks: () => [] } as unknown as MediaStream;

    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    try {
      mixer.attachPeer('peer-1', fakeStream, fakeCtx as unknown as AudioContext);

      const sinkContainer = document.querySelector('[data-kadr-voice-sinks="true"]');
      expect(sinkContainer).not.toBeNull();
      const audioEl = sinkContainer?.querySelector('audio');
      expect(audioEl).not.toBeNull();
      expect(audioEl?.muted).toBe(true);
      expect(audioEl?.hasAttribute('playsinline')).toBe(true);
      expect(audioEl?.hasAttribute('webkit-playsinline')).toBe(true);

      // Detaching peer removes <audio> element and disconnects AudioNodes
      mixer.detachPeer('peer-1');
      expect(sinkContainer?.querySelectorAll('audio').length).toBe(0);
      expect(fakeCtx.disconnected).toContain('source');
      expect(fakeCtx.disconnected).toContain('gain');

      // Destroy removes sink container cleanly
      mixer.destroy();
      expect(document.querySelector('[data-kadr-voice-sinks="true"]')).toBeNull();
    } finally {
      HTMLMediaElement.prototype.play = origPlay;
    }
  });

  it('[BUG] direct-media HLS fatal NETWORK_ERROR caps retries and surfaces error instead of infinite startLoad() loop', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    // Import Hls module and spy on its prototype/methods via an .m3u8 mount
    const HlsModule = await import('hls.js');
    const HlsClass = HlsModule.default;

    let errorHandler: ((ev: string, data: { fatal: boolean; type: string; details: string }) => void) | null = null;
    let startLoadCalls = 0;

    vi.spyOn(HlsClass, 'isSupported').mockReturnValue(true);
    const onSpy = vi
      .spyOn(
        HlsClass.prototype as unknown as {
          on: (event: string, cb: (...args: unknown[]) => void) => unknown;
        },
        'on'
      )
      .mockImplementation(function (
        this: unknown,
        event: string,
        cb: (...args: unknown[]) => void
      ) {
        if (event === HlsClass.Events.ERROR) {
          errorHandler = cb as typeof errorHandler;
        }
        return this;
      });
    vi.spyOn(HlsClass.prototype, 'loadSource').mockImplementation(() => {});
    vi.spyOn(HlsClass.prototype, 'attachMedia').mockImplementation(() => {});
    vi.spyOn(HlsClass.prototype, 'startLoad').mockImplementation(() => {
      startLoadCalls += 1;
    });
    vi.spyOn(HlsClass.prototype, 'destroy').mockImplementation(() => {});

    const ref = directMediaProvider.match('https://cdn.example.com/broken/stream.m3u8')!;
    const instance = await directMediaProvider.mount(container, ref, makeMountEnv());
    const errors: ProviderEvent[] = [];
    instance.onEvent((e) => {
      if (e.type === 'error') errors.push(e);
    });

    expect(errorHandler).not.toBeNull();
    // Simulate 10 consecutive fatal NETWORK_ERRORs on a 404/broken manifest
    for (let i = 0; i < 10; i += 1) {
      errorHandler!(HlsClass.Events.ERROR, {
        fatal: true,
        type: HlsClass.ErrorTypes.NETWORK_ERROR,
        details: 'manifestLoadError',
      });
    }

    const finalStatus = instance.getState().status;
    instance.destroy();
    onSpy.mockRestore();

    // Must stop retrying after bounded attempts and emit a fatal error!
    expect(startLoadCalls).toBeLessThan(10);
    expect(errors.length).toBeGreaterThan(0);
    expect(finalStatus).toBe('error');
  });

  it('[BUG] direct-media non-CORS retry tears down pre-attached WebAudio graph to prevent silent cross-origin playback', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const fakeCtx = createFakeAudioContext();
    const origAC = window.AudioContext;
    const origPlay = HTMLMediaElement.prototype.play;
    const origLoad = HTMLMediaElement.prototype.load;

    (window as unknown as { AudioContext: unknown }).AudioContext = vi.fn(() => fakeCtx);
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.load = vi.fn();

    try {
      const ref = directMediaProvider.match('https://nocors.example.com/movie.mp4')!;
      const instance = await directMediaProvider.mount(container, ref, makeMountEnv());

      // Caller triggers dialogue normalizer or play() BEFORE loadedmetadata fires
      instance.setDialogueNormalizer?.(true);
      expect(fakeCtx.createMediaElementSource).toHaveBeenCalledTimes(1);

      // Now CORS load fails before loadedmetadata -> triggers single non-CORS fallback
      const video = instance.getVideoElement!()!;
      video.dispatchEvent(new Event('error'));
      expect(video.hasAttribute('crossorigin')).toBe(false);

      // If WebAudio remained attached to a non-CORS video element, Chromium outputs pure silence!
      // And video.volume must reflect ducking (not stay stuck at 1.0 under WebAudio branch).
      instance.setVolume(0.5);
      instance.setDuckingMultiplier?.(0.4);
      expect(fakeCtx.isClosed()).toBe(true);
      expect(video.volume).toBeCloseTo(0.2, 2);

      instance.destroy();
    } finally {
      (window as unknown as { AudioContext: unknown }).AudioContext = origAC;
      HTMLMediaElement.prototype.play = origPlay;
      HTMLMediaElement.prototype.load = origLoad;
    }
  });

  it('[PASS] Subtitle parser handles XSS payloads safely via plain textContent, rejects malformed/empty files', async () => {
    expect(parseSubtitles('')).toEqual([]);
    expect(parseSubtitles('\uFEFF   \n\n')).toEqual([]);
    expect(parseSubtitles('not a subtitle\n00:00:05,000 --> 00:00:02,000\nreversed')).toEqual([]);

    const maliciousSrt = `1
00:00:01,000 --> 00:00:04,000
<img src=x onerror=alert(1)><b>Hello</b>

2
00:00:05,000 --> 00:00:08,000
{\\an8}<script>alert('xss')</script>World
`;
    const cues = parseSubtitles(maliciousSrt);
    expect(cues).toHaveLength(2);
    expect(cues[0]?.text).toBe('Hello');
    expect(cues[1]?.text).not.toContain('<script>');

    // Verify rendering into direct-media subtitle overlay creates zero injected HTML elements
    const container = document.createElement('div');
    document.body.appendChild(container);
    const origLoad = HTMLMediaElement.prototype.load;
    HTMLMediaElement.prototype.load = vi.fn();
    try {
      const ref = directMediaProvider.match('https://cdn.example.com/v.mp4')!;
      const inst = await directMediaProvider.mount(container, ref, makeMountEnv());
      const video = inst.getVideoElement!()!;
      Object.defineProperty(video, 'currentTime', { value: 2, writable: true });
      inst.setSubtitles?.(
        [
          {
            id: 'sub-1',
            label: 'XSS',
            format: 'srt',
            rawContent: maliciousSrt,
            cues: [{ id: 'c0', startSeconds: 1, endSeconds: 4, text: '<img src=x onerror=alert(1)>' }],
          },
        ],
        'sub-1',
        { enabled: true, fontSizePx: 20, bottomOffsetPct: 8, backgroundOpacity: 0.7, timeOffsetSeconds: 0 }
      );
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('script')).toBeNull();
      inst.destroy();
    } finally {
      HTMLMediaElement.prototype.load = origLoad;
    }

    // Check cuesToVtt roundtrip
    const vtt = cuesToVtt(cues);
    expect(vtt.startsWith('WEBVTT')).toBe(true);
  });

  it('[BUG] Concurrent joinVoice() calls do not leak unstopped getUserMedia microphone tracks', async () => {
    const fakeCtx = createFakeAudioContext();
    const origAC = window.AudioContext;
    const origMediaDevices = navigator.mediaDevices;

    const stoppedTracks: string[] = [];
    let callCount = 0;
    const resolvers: Array<() => void> = [];

    const mockGetUserMedia = vi.fn(() => {
      const id = ++callCount;
      return new Promise<MediaStream>((resolve) => {
        resolvers.push(() => {
          resolve({
            id: `mic-${id}`,
            getAudioTracks: () => [{ stop: () => stoppedTracks.push(`mic-${id}`), applyConstraints: vi.fn(async () => {}) }],
            getTracks: () => [{ stop: () => stoppedTracks.push(`mic-${id}`) }],
          } as unknown as MediaStream);
        });
      });
    });

    (window as unknown as { AudioContext: unknown }).AudioContext = vi.fn(() => fakeCtx);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: mockGetUserMedia },
    });

    try {
      const engine = createVoiceEngine();
      // User double-clicks Join Voice while permission prompt is pending
      const p1 = engine.joinVoice(true);
      const p2 = engine.joinVoice(true);

      resolvers.forEach((r) => r());
      await Promise.all([p1, p2]);

      engine.leaveVoice();
      engine.destroy();

      // Either getUserMedia is deduplicated to 1 call, OR EVERY acquired mic track is stopped on leaveVoice!
      expect(stoppedTracks.length).toBe(callCount);
    } finally {
      (window as unknown as { AudioContext: unknown }).AudioContext = origAC;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      });
    }
  });

  it('[BUG] PttController ignores setManualPressed() when disabled (VAD mode) or after destroy()', () => {
    const changes: boolean[] = [];
    const ptt = new PttController('KeyV', (pressed) => changes.push(pressed));

    // Disabled (VAD mode)
    ptt.setEnabled(false);
    ptt.setManualPressed(true);
    expect(changes).toEqual([]);

    // Destroyed
    ptt.setEnabled(true);
    ptt.destroy();
    ptt.setManualPressed(true);
    expect(changes).toEqual([]);
  });

  it('[BUG] loadExternalScript removes failed <script> element so subsequent retry can succeed', async () => {
    const src = 'https://example.invalid/sdk-retry-test.js';
    const p1 = loadExternalScript(src, { timeoutMs: 200 });
    const firstTag = document.querySelector(`script[src="${src}"]`)!;
    expect(firstTag).not.toBeNull();
    firstTag.dispatchEvent(new Event('error'));
    await expect(p1).rejects.toThrow();

    // Retry MUST insert a fresh script tag (not attach listeners to the dead failed tag)
    const p2 = loadExternalScript(src, { timeoutMs: 150 });
    // Prevent unhandled rejection when assertion fails before timeout fires
    p2.catch(() => {});
    const secondTag = document.querySelector(`script[src="${src}"]`)!;
    expect(secondTag).not.toBe(firstTag);
    secondTag.dispatchEvent(new Event('load'));
    await expect(p2).resolves.toBeUndefined();
  });

  it('[BUG] localFileProvider does not falsely advertise supportsAudioDuckingGainNode without a Web Audio GainNode', () => {
    // local-file uses only HTMLVideoElement.volume (read-only on iOS Safari), not a Web Audio GainNode
    expect(localFileProvider.capabilities.supportsAudioDuckingGainNode).toBe(false);
  });
});

// ===========================================================================
// 4. DISTRIBUTED SYNC, FAILOVER, GOVERNANCE & WEBRTC TOPOLOGY
// ===========================================================================

describe('4. Distributed Sync, Failover, Governance & WebRTC Topology', () => {
  function createMockCoordinatorHarness(initialHost: ReturnType<typeof makeEd25519Identity>) {
    const sentEnvelopes: Array<Record<string, unknown>> = [];
    let envelopeHandler: ((env: TransportEnvelope) => void) | null = null;

    const platform = {
      kind: 'web-pwa' as const,
      getIdentity: vi.fn(async () => initialHost),
      signPayload: vi.fn(async (bytes: Uint8Array) => ed25519.sign(bytes, initialHost.priv)),
      verifySignature: vi.fn(async (pubHex: string, bytes: Uint8Array, sig: Uint8Array) =>
        ed25519.verify(sig, bytes, Uint8Array.from(pubHex.match(/.{2}/g)!.map((b) => parseInt(b, 16))))
      ),
    };

    const transport = {
      connect: vi.fn(async (params: { roomId: string; roomSecret: string }) =>
        deriveRoomKeys(params.roomId, params.roomSecret)
      ),
      disconnect: vi.fn(async () => {}),
      updateRole: vi.fn(),
      updateNetworkConfig: vi.fn(async () => {}),
      send: vi.fn(async (env: Record<string, unknown>) => {
        sentEnvelopes.push(env);
      }),
      forceRelayFallback: vi.fn(),
      setLocalMediaStream: vi.fn(async () => {}),
      setLocalVoiceStream: vi.fn(async () => {}),
      getPeerConnections: () => new Map(),
      getHealthSummary: () => ({
        topology: 'mesh' as const,
        activePrimaryTransport: 'webrtc-dc' as const,
        selfRoute: 'direct-p2p' as const,
        connectedP2PPeers: 1,
        totalKnownPeers: 1,
        relays: [],
        peers: [],
        isServerlessOnly: true,
        relayFallbackForced: false,
      }),
      collectTelemetry: vi.fn(),
      onEnvelope: (cb: (env: TransportEnvelope) => void) => {
        envelopeHandler = cb;
        return () => {
          envelopeHandler = null;
        };
      },
      onHealthChange: () => () => {},
      onPeerJoin: () => () => {},
      onPeerLeave: () => () => {},
      onRemoteMediaStream: () => () => {},
      connectStreamChat: vi.fn(async () => {}),
      disconnectStreamChat: vi.fn(),
      onStreamChatMessage: () => () => {},
    };

    const networkConfig: NetworkUserConfig = {
      signalingMode: 'serverless',
      signalingServerUrl: '',
      enableMicroSignaling: false,
      nostrRelays: [],
      enableNostr: false,
      trackerUrls: [],
      enableTrackerFallback: false,
      forceRelayFallback: false,
      customIceServers: [],
      matrix: { enabled: false, homeserverUrl: '', roomIdOrAlias: '' },
    };

    const controller = createRoomSessionController({
      platform: platform as never,
      transport: transport as never,
      getNetworkConfig: () => networkConfig,
      persistSnapshot: async () => {},
      loadSnapshot: async () => null,
    });

    return {
      controller,
      sentEnvelopes,
      deliver: async (env: TransportEnvelope) => {
        envelopeHandler?.(env);
        // Allow async envelope handler microtasks to settle
        await new Promise((r) => setTimeout(r, 15));
      },
    };
  }

  it('[BUG] upsertParticipant prevents newly joining viewers from self-assigning role="host"/"co-host" or joinedAtMs=1', () => {
    const host = makeEd25519Identity('RealHost');
    const attacker = makeEd25519Identity('MaliciousViewer');

    const snap = createInitialSnapshot({
      roomId: 'CinemaRoom',
      host: makeParticipant(host, 'host', 10_000),
      governancePreset: 'cinema',
      nowMs: 10_000,
    });

    // Attacker sends presence-beacon claiming role='host' and joinedAtMs=1
    const updated = upsertParticipant(
      snap,
      makeParticipant(attacker, 'host', 1),
      20_000
    );

    const added = updated.participants.find((p) => p.peerId === attacker.peerId)!;
    // New non-host peer MUST be forced to 'viewer' and server/host clock joinedAtMs >= 20_000!
    expect(added.role).toBe('viewer');
    expect(added.joinedAtMs).toBeGreaterThanOrEqual(20_000);
    expect(canPerformAction(updated, attacker.peerId, { type: 'banPeer', targetPeerId: host.peerId }).allowed).toBe(false);
    expect(canPerformAction(updated, attacker.peerId, { type: 'setGovernance', patch: { viewersCanControlPlayback: true } }).allowed).toBe(false);
  });

  it('[BUG] presence-beacon cannot overwrite Host publicKeyHex to forge Host-signed room actions', async () => {
    const host = makeEd25519Identity('RealHost');
    const attacker = makeEd25519Identity('Attacker');
    const harness = createMockCoordinatorHarness(host);

    const { roomId } = await harness.controller.createRoom({ governancePreset: 'cinema' });

    // Attacker sends spoofed presence-beacon using Host's peerId but Attacker's publicKeyHex!
    await harness.deliver({
      id: 'env-spoof-key',
      kind: 'presence-beacon',
      roomId,
      senderPeerId: attacker.peerId,
      lamport: 2,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: {
        participant: {
          ...makeParticipant(host, 'host', 1000),
          publicKeyHex: attacker.publicKeyHex,
        },
      },
    });

    // Host's stored publicKeyHex MUST NOT have been overwritten by attacker!
    const snap = harness.controller.getViewModel().snapshot!;
    const hostEntry = snap.participants.find((p) => p.peerId === host.peerId)!;
    expect(hostEntry.publicKeyHex).toBe(host.publicKeyHex);

    // Forged action signed with attacker's key claiming actorPeerId = host.peerId MUST be rejected!
    const forgedUnsigned: Omit<SignedRoomAction, 'signatureHex'> = {
      actionId: 'forged-gov',
      actorPeerId: host.peerId,
      actorName: 'RealHost',
      lamport: 99,
      timestampMs: Date.now(),
      action: { type: 'setGovernance', patch: { viewersCanControlPlayback: true } },
    };
    const forgedSig = bytesToHex(ed25519.sign(canonicalActionBytes(forgedUnsigned), attacker.priv));
    await harness.deliver({
      id: 'env-forged-act',
      kind: 'room-action',
      roomId,
      senderPeerId: attacker.peerId,
      lamport: 99,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: { ...forgedUnsigned, signatureHex: forgedSig },
    });

    expect(harness.controller.getViewModel().snapshot!.governance.viewersCanControlPlayback).toBe(false);
    harness.controller.destroy();
  });

  it('[BUG] Active live Host rejects unauthorized viewer claimHost coup and forged room-snapshot takeover', async () => {
    const host = makeEd25519Identity('LiveHost');
    const viewer = makeEd25519Identity('RogueViewer');
    const harness = createMockCoordinatorHarness(host);

    const { roomId } = await harness.controller.createRoom({ governancePreset: 'cinema' });

    // Viewer joins legitimately
    await harness.deliver({
      id: 'env-join',
      kind: 'presence-beacon',
      roomId,
      senderPeerId: viewer.peerId,
      lamport: 2,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: { participant: makeParticipant(viewer, 'viewer', Date.now()) },
    });

    // Rogue viewer attempts claimHost coup while Host is alive!
    const coupAction = signRoomActionWithKey(viewer, 10, { type: 'claimHost', newEpoch: 2 });
    await harness.deliver({
      id: 'env-coup',
      kind: 'room-action',
      roomId,
      senderPeerId: viewer.peerId,
      lamport: 10,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: coupAction,
    });

    // Live Host MUST NOT abdicate to a viewer coup!
    expect(harness.controller.getViewModel().isHost).toBe(true);
    expect(harness.controller.getViewModel().snapshot!.hostPeerId).toBe(host.peerId);
    harness.controller.destroy();
  });

  it('[BUG] subtitle-share envelope respects room governance (viewer cannot inject subtitles in Cinema mode)', async () => {
    const host = makeEd25519Identity('Host');
    const viewer = makeEd25519Identity('Viewer');
    const harness = createMockCoordinatorHarness(host);

    const { roomId } = await harness.controller.createRoom({ governancePreset: 'cinema' });

    await harness.deliver({
      id: 'env-v-join',
      kind: 'presence-beacon',
      roomId,
      senderPeerId: viewer.peerId,
      lamport: 2,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: { participant: makeParticipant(viewer, 'viewer', Date.now()) },
    });

    // In cinema mode, viewer sending subtitle-share MUST be rejected (not re-signed by Host!)
    await harness.deliver({
      id: 'env-sub-bypass',
      kind: 'subtitle-share',
      roomId,
      senderPeerId: viewer.peerId,
      lamport: 5,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: {
        id: 'injected-sub',
        label: 'Injected',
        format: 'srt',
        rawContent: '1\n00:00:00,000 --> 00:00:10,000\nSpam',
        cues: [{ id: 'c0', startSeconds: 0, endSeconds: 10, text: 'Spam' }],
      },
    });

    expect(harness.controller.getViewModel().snapshot!.sharedSubtitles).toHaveLength(0);
    harness.controller.destroy();
  });

  it('[BUG] Room coordinator rejects replayed SignedRoomAction wrapped in a fresh TransportEnvelope', async () => {
    const host = makeEd25519Identity('Host');
    const cohost = makeEd25519Identity('CoHost');
    const harness = createMockCoordinatorHarness(host);

    const { roomId } = await harness.controller.createRoom({ governancePreset: 'open-party' });

    await harness.deliver({
      id: 'env-ch-join',
      kind: 'presence-beacon',
      roomId,
      senderPeerId: cohost.peerId,
      lamport: 2,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: { participant: makeParticipant(cohost, 'viewer', Date.now()) },
    });

    const addMediaAction = signRoomActionWithKey(
      cohost,
      5,
      {
        type: 'queueAdd',
        media: {
          providerId: 'youtube',
          sourceId: 'dQw4w9WgXcQ',
          canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          originalInput: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
          aspectHint: '16:9',
        },
      },
      'unique-action-id-001'
    );

    // First delivery
    await harness.deliver({
      id: 'env-first',
      kind: 'room-action',
      roomId,
      senderPeerId: cohost.peerId,
      lamport: 5,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: addMediaAction,
    });
    expect(harness.controller.getViewModel().snapshot!.queue).toHaveLength(1);

    // Replay the EXACT same SignedRoomAction inside a fresh TransportEnvelope (new envelope.id)
    await harness.deliver({
      id: 'env-replay',
      kind: 'room-action',
      roomId,
      senderPeerId: cohost.peerId,
      lamport: 5,
      sentAtMs: Date.now() + 1000,
      reliability: 'reliable-ordered',
      payload: addMediaAction,
    });

    // Replayed action MUST be deduplicated/rejected so queue does not grow to 2!
    expect(harness.controller.getViewModel().snapshot!.queue).toHaveLength(1);
    harness.controller.destroy();
  });

  it('[BUG] mergeSnapshots equal-epoch split-brain tie-breaking agrees with rankHostCandidates (Co-Host / smaller peerId wins)', () => {
    const oldHost = makeEd25519Identity('OldHost');
    const cohost = { ...makeEd25519Identity('CoHost'), peerId: 'peer_a_cohost' };
    const viewer = { ...makeEd25519Identity('Viewer'), peerId: 'peer_z_viewer' };

    const base = createInitialSnapshot({
      roomId: 'SplitRoom',
      host: makeParticipant(oldHost, 'host', 1000),
      nowMs: 1000,
    });
    const withPeers: ReplicatedRoomSnapshot = {
      ...base,
      participants: [
        makeParticipant(oldHost, 'host', 1000),
        makeParticipant(cohost, 'co-host', 2000),
        makeParticipant(viewer, 'viewer', 5000),
      ],
    };

    // Deterministic candidate ranking MUST pick cohost first
    const ranked = rankHostCandidates(withPeers.participants, oldHost.peerId);
    expect(ranked[0]?.peerId).toBe(cohost.peerId);

    // Both claim hostEpoch = 2 concurrently during a brief network split (same lamport counter!)
    const snapA = applyRoomAction(
      withPeers,
      signRoomActionWithKey(cohost, 10, { type: 'claimHost', newEpoch: 2 }),
      10_000
    ).snapshot;
    const snapB = applyRoomAction(
      withPeers,
      signRoomActionWithKey(viewer, 10, { type: 'claimHost', newEpoch: 2 }),
      10_000
    ).snapshot;

    // When partition heals, mergeSnapshots MUST pick the deterministic rank-0 Co-Host,
    // NOT the lexicographically greater peerId viewer!
    const merged1 = mergeSnapshots(snapA, snapB);
    const merged2 = mergeSnapshots(snapB, snapA);
    expect(merged1.hostPeerId).toBe(cohost.peerId);
    expect(merged2.hostPeerId).toBe(cohost.peerId);
  });

  it('[PASS] HostFailoverWatchdog triggers within HOST_HEARTBEAT_TIMEOUT_MS even if initial hostEpoch=1 was never preceded by a heartbeat', () => {
    const host = makeEd25519Identity('Host');
    const peer = makeEd25519Identity('Peer');
    const base = createInitialSnapshot({
      roomId: 'FailoverRoom',
      host: makeParticipant(host, 'host', 1000),
      nowMs: 1000,
    });
    const snap: ReplicatedRoomSnapshot = {
      ...base,
      participants: [
        makeParticipant(host, 'host', 1000),
        makeParticipant(peer, 'co-host', 2000),
      ],
    };

    // Watchdog initialized at t=1000 (just like joinRoom() calls failover.reset(joinedAtMs))
    const watchdog = new HostFailoverWatchdog(4_500, 1_500, 1_000);

    // Host vanishes immediately; first evaluation happens at t=5_600 (> 4.5s timeout!)
    const decision = watchdog.evaluate({
      snapshot: snap,
      localPeerId: peer.peerId,
      nowMs: 5_600,
    });

    expect(decision.isHostTimedOut).toBe(true);
    expect(decision.shouldClaim).toBe(true);
  });

  it('[BUG] Non-host rejects unauthenticated forged host-heartbeat with inflated hostEpoch', async () => {
    const realHost = makeEd25519Identity('RealHost');
    const viewer = makeEd25519Identity('HonestViewer');
    const attacker = makeEd25519Identity('Attacker');
    const harness = createMockCoordinatorHarness(viewer);

    await harness.controller.joinRoom('HeartbeatRoom', 'AAAAAAAAAAA');

    const initialSnap = createInitialSnapshot({
      roomId: 'HeartbeatRoom',
      host: makeParticipant(realHost, 'host', 1000),
      nowMs: 1000,
    });
    const snapWithPeers: ReplicatedRoomSnapshot = {
      ...initialSnap,
      participants: [
        makeParticipant(realHost, 'host', 1000),
        makeParticipant(viewer, 'viewer', 2000),
        makeParticipant(attacker, 'viewer', 3000),
      ],
    };

    await harness.deliver({
      id: 'env-init-snap',
      kind: 'room-snapshot',
      roomId: 'HeartbeatRoom',
      senderPeerId: realHost.peerId,
      lamport: 1,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: snapWithPeers,
    });
    expect(harness.controller.getViewModel().snapshot!.hostPeerId).toBe(realHost.peerId);

    // Attacker sends unsigned host-heartbeat with hostEpoch=999
    await harness.deliver({
      id: 'env-forged-hb',
      kind: 'host-heartbeat',
      roomId: 'HeartbeatRoom',
      senderPeerId: attacker.peerId,
      lamport: 50,
      sentAtMs: Date.now(),
      reliability: 'unreliable-unordered',
      payload: {
        hostEpoch: 999,
        lamport: 50,
        hostNowMs: Date.now(),
        playback: {
          ...snapWithPeers.playback,
          positionSeconds: 9999,
          revision: 99,
        },
      },
    });

    // Viewer MUST NOT hand Host authority to an unsigned spoofed host-heartbeat!
    expect(harness.controller.getViewModel().snapshot!.hostPeerId).toBe(realHost.peerId);
    harness.controller.destroy();
  });

  it('[BUG] Live Host cannot be banned from its own room via a forged room-snapshot with higher hostEpoch', async () => {
    const host = makeEd25519Identity('RealHost');
    const attacker = makeEd25519Identity('RogueViewer');
    const harness = createMockCoordinatorHarness(host);

    const { roomId } = await harness.controller.createRoom({ governancePreset: 'cinema' });
    const currentSnap = harness.controller.getViewModel().snapshot!;

    // Attacker crafts a forged room-snapshot banning the real Host!
    const forgedSnapshot: ReplicatedRoomSnapshot = {
      ...currentSnap,
      hostPeerId: attacker.peerId,
      hostEpoch: currentSnap.hostEpoch + 100,
      lamport: { counter: currentSnap.lamport.counter + 100, peerId: attacker.peerId },
      bans: [
        {
          peerId: host.peerId,
          displayName: host.displayName,
          bannedByPeerId: attacker.peerId,
          bannedAtMs: Date.now(),
          reason: 'forged',
        },
      ],
    };

    await harness.deliver({
      id: 'env-forged-ban-snap',
      kind: 'room-snapshot',
      roomId,
      senderPeerId: attacker.peerId,
      lamport: forgedSnapshot.lamport.counter,
      sentAtMs: Date.now(),
      reliability: 'reliable-ordered',
      payload: forgedSnapshot,
    });

    expect(harness.controller.getViewModel().connectionStatus).toBe('connected');
    expect(harness.controller.getViewModel().isHost).toBe(true);
    harness.controller.destroy();
  });

  it('[BUG] TransportBus in 7-peer Host-Star mode treats Host-routed WebRTC send as delivered without duplicating to every relay', async () => {
    // Verify using mocked RTCPeerConnection + BroadcastChannel
    let dcSendCount = 0;
    let bcPostCount = 0;

    class FakeDataChannel {
      label: string;
      readyState = 'open';
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(label: string) {
        this.label = label;
      }
      send() {
        dcSendCount += 1;
      }
      close() {
        this.readyState = 'closed';
      }
    }

    class FakePC {
      iceConnectionState = 'connected';
      connectionState = 'connected';
      signalingState = 'stable';
      localDescription = null;
      remoteDescription = null;
      createDataChannel = vi.fn((label: string) => new FakeDataChannel(label));
      createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'v=0' }));
      setLocalDescription = vi.fn(async () => {});
      close = vi.fn();
    }

    const bcInstances: FakeBC[] = [];
    class FakeBC {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor() {
        bcInstances.push(this);
      }
      postMessage(data: { kind?: string }) {
        if (data?.kind === 'envelope') {
          bcPostCount += 1;
        }
      }
      close() {}
    }

    const origPC = globalThis.RTCPeerConnection;
    const origBC = globalThis.BroadcastChannel;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePC;
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = FakeBC;

    try {
      const bus = createTransportBus();
      const keys = await bus.connect({
        roomId: 'StarRoom7',
        roomSecret: 'AAAAAAAAAAA',
        localPeerId: 'viewer_1',
        isHost: false,
        networkConfig: {
          signalingMode: 'serverless',
          signalingServerUrl: '',
          enableMicroSignaling: false,
          nostrRelays: [],
          enableNostr: false,
          trackerUrls: [],
          enableTrackerFallback: false,
          forceRelayFallback: false,
          customIceServers: [],
          matrix: { enabled: false, homeserverUrl: '', roomIdOrAlias: '' },
        },
      });

      // Deliver a valid encrypted host-heartbeat from host_0 over BroadcastChannel so bus learns hostPeerId = 'host_0'
      const hbEnvelope: TransportEnvelope = {
        id: 'hb-host-0',
        kind: 'host-heartbeat',
        roomId: 'StarRoom7',
        senderPeerId: 'host_0',
        lamport: 1,
        sentAtMs: Date.now(),
        reliability: 'unreliable-unordered',
        payload: { hostEpoch: 1 },
      };
      const encHb = await encryptPayload(keys.cipherKey, hbEnvelope, keys.publicTopicId);
      bcInstances[0]?.onmessage?.(
        new MessageEvent('message', {
          data: {
            v: 1,
            topicId: keys.publicTopicId,
            senderPeerId: 'host_0',
            kind: 'envelope',
            encrypted: encHb,
            sentAtMs: Date.now(),
          },
        })
      );
      await new Promise((r) => setTimeout(r, 15));

      // Set up 7-peer Host-Star room where viewer_1 has an open DC to host_0
      bus.updateRole(false, ['host_0', 'viewer_2', 'viewer_3', 'viewer_4', 'viewer_5', 'viewer_6']);
      expect(bus.getHealthSummary().topology).toBe('host-star');

      // Reset counts after initial setup
      dcSendCount = 0;
      bcPostCount = 0;

      // Send a live reaction (NOT a control/presence/chat packet) — Host forwards over Star DC!
      await bus.send({
        kind: 'reaction',
        lamport: 5,
        reliability: 'unreliable-unordered',
        payload: { id: 'r1', senderPeerId: 'viewer_1', senderName: 'V1', kind: 'fire', sentAtMs: Date.now() },
      });

      await bus.disconnect();

      // Must be sent via P2P DataChannel to Host and NOT duplicated over BroadcastChannel/relay fallback!
      expect(dcSendCount).toBeGreaterThanOrEqual(1);
      expect(bcPostCount).toBe(0);
    } finally {
      (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = origPC;
      (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = origBC;
    }
  });

  it('[BUG] WebRtcMeshStarManager retains knownPeers count when trimming viewer edges in 7-peer Host-Star mode (no Mesh/Star oscillation)', () => {
    class FakeRTCPeerConnection {
      iceConnectionState = 'new';
      connectionState = 'new';
      signalingState = 'stable';
      localDescription = null;
      remoteDescription = null;
      createDataChannel = vi.fn((label: string) => ({
        label,
        readyState: 'open',
        send: vi.fn(),
        close: vi.fn(),
      }));
      createOffer = vi.fn(async () => ({ type: 'offer', sdp: 'v=0' }));
      setLocalDescription = vi.fn(async () => {});
      close = vi.fn();
    }

    const origPC = globalThis.RTCPeerConnection;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakeRTCPeerConnection;
    try {
      const mgr = new WebRtcMeshStarManager({
        onSignal: vi.fn(),
        onEnvelope: vi.fn(),
      });
      mgr.start({
        localPeerId: 'viewer_1',
        isHost: false,
        hostPeerId: 'host_0',
        customIceServers: [],
      });

      // Discover 6 other peers (7 total including self -> host-star)
      const others = ['host_0', 'viewer_2', 'viewer_3', 'viewer_4', 'viewer_5', 'viewer_6'];
      for (const p of others) {
        mgr.registerDiscoveredPeer(p);
      }
      expect(mgr.getTopology()).toBe('host-star');

      // Now updateTopology trims non-host viewer edges
      mgr.updateTopology(false, 'host_0', others);
      expect(mgr.getTopology()).toBe('host-star');

      // Subsequent updateTopology (without re-passing full list) MUST STAY 'host-star', NOT flip back to 'mesh'!
      mgr.updateTopology(false, 'host_0');
      expect(mgr.getTopology()).toBe('host-star');

      mgr.stop();
    } finally {
      (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = origPC;
    }
  });
});
