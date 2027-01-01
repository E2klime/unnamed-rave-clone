import 'fake-indexeddb/auto';
import { describe, expect, it, afterEach } from 'vitest';
import {
  TMA_STARTAPP_MAX_BYTES,
  TMA_STARTAPP_PATTERN,
  buildRoomShareLinks,
  buildTelegramInviteUrl,
  buildWebInviteUrl,
  createRoomInvite,
  decodeStartAppParam,
  encodeStartAppParam,
  fromBase64Url,
  generateRoomId,
  generateRoomSecret,
  isValidRoomId,
  isValidRoomSecret,
  isValidStartAppParam,
  parseInviteLink,
  parseWebLocation,
  toBase64Url,
} from '../src/platform/deeplink';
import {
  IdentityManager,
  createIdentityManager,
  verifyEd25519Signature,
} from '../src/platform/identity';
import {
  KadrStorage,
  createKadrStorage,
  type RecentRoomRecord,
  type StoredWatchHistoryEntry,
} from '../src/platform/storage';

describe('Cross-platform Deep-Link Codec (Web <-> Telegram Mini App)', () => {
  it('round-trips generated invites identically across Web URL, TMA URL, and startapp param', () => {
    for (let i = 0; i < 20; i += 1) {
      const invite = createRoomInvite();
      const links = buildRoomShareLinks(invite, {
        webOrigin: 'https://kadr.example',
        tmaBot: 'kadr_watch_bot',
        tmaApp: 'app',
      });

      expect(links.webUrl).toBe(`https://kadr.example/r/${invite.roomId}#k=${invite.roomSecret}`);
      expect(links.telegramUrl).toBe(
        `https://t.me/kadr_watch_bot/app?startapp=r_${invite.roomId}__k_${invite.roomSecret}`
      );
      expect(links.startAppParam).toMatch(TMA_STARTAPP_PATTERN);
      expect(new TextEncoder().encode(links.startAppParam).byteLength).toBeLessThanOrEqual(
        TMA_STARTAPP_MAX_BYTES
      );

      expect(decodeStartAppParam(links.startAppParam)).toEqual(invite);
      expect(parseInviteLink(links.webUrl)).toEqual(invite);
      expect(parseInviteLink(links.telegramUrl)).toEqual(invite);
      expect(parseInviteLink(links.startAppParam)).toEqual(invite);
      expect(parseWebLocation(`/r/${invite.roomId}#k=${invite.roomSecret}`)).toEqual(invite);
      expect(parseWebLocation(`/?tgWebAppStartParam=${links.startAppParam}`)).toEqual(invite);
      expect(parseWebLocation(`/#tgWebAppStartParam=${links.startAppParam}`)).toEqual(invite);
    }
  });

  it('encodes/decodes unpadded Base64URL and rejects standard Base64 chars (+, /, =)', () => {
    const sample = new Uint8Array([0xfb, 0xff, 0xfe, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
    const encoded = toBase64Url(sample);
    expect(encoded).not.toMatch(/[+/=]/);
    expect(Array.from(fromBase64Url(encoded))).toEqual(Array.from(sample));

    expect(() => fromBase64Url('abc+defg')).toThrow();
    expect(() => fromBase64Url('abc/defg')).toThrow();
    expect(() => fromBase64Url('abcdefgh==')).toThrow();
    expect(() => fromBase64Url('')).toThrow();
    expect(() => fromBase64Url('a')).toThrow();
  });

  it('strictly enforces ^[A-Za-z0-9_-]{1,512}$ and rejects forbidden chars & >512 byte payloads', () => {
    const validSecret = generateRoomSecret(32);

    const invalidStartAppPayloads = [
      '',
      'r_abc__k_sec+ret123456',
      'r_abc__k_sec/ret123456',
      'r_abc__k_secret123456=',
      'r_abc__k_secret#123456',
      'r_abc__k_secret 123456',
      'r_комната__k_' + validSecret,
      'r_abc__k_секрет12345678',
      'x_abc__k_' + validSecret, // wrong prefix
      'r___k_' + validSecret, // empty roomId
      'r_abc__k_', // empty secret
      'r_ab__k_' + validSecret, // roomId too short (<3)
      'r_abc_k_' + validSecret, // malformed delimiter
      'a'.repeat(513), // >512 bytes
      `r_abc__k_${'A'.repeat(505)}`, // >512 bytes
    ];

    for (const payload of invalidStartAppPayloads) {
      expect(decodeStartAppParam(payload), `should reject: ${payload.slice(0, 40)}`).toBeNull();
    }

    expect(isValidStartAppParam('a'.repeat(512))).toBe(true);
    expect(isValidStartAppParam('a'.repeat(513))).toBe(false);
    expect(isValidStartAppParam('valid+bad')).toBe(false);
    expect(isValidStartAppParam('valid/bad')).toBe(false);
    expect(isValidStartAppParam('valid=bad')).toBe(false);
    expect(isValidStartAppParam('valid#bad')).toBe(false);
    expect(isValidStartAppParam('valid bad')).toBe(false);
    expect(isValidStartAppParam('привет')).toBe(false);

    expect(() =>
      encodeStartAppParam({ roomId: '', roomSecret: validSecret })
    ).toThrow();
    expect(() =>
      encodeStartAppParam({ roomId: 'room123', roomSecret: '' })
    ).toThrow();
    expect(() =>
      encodeStartAppParam({ roomId: 'room+123', roomSecret: validSecret })
    ).toThrow();
    expect(() =>
      encodeStartAppParam({ roomId: 'room123', roomSecret: validSecret + '=' })
    ).toThrow();
    expect(() =>
      buildWebInviteUrl({ roomId: 'room/bad', roomSecret: validSecret })
    ).toThrow();
    expect(() =>
      buildTelegramInviteUrl({ roomId: 'room123', roomSecret: 'short' })
    ).toThrow();
  });

  it('rejects or safely round-trips roomIds with delimiter-adjacent underscores (e.g. "abc__k")', () => {
    const secret = generateRoomSecret(32);
    // Edge case: roomId = "abc__k" does not contain "__k_", but "r_" + "abc__k" + "__k_" + secret
    // forms "r_abc__k__k_<secret>" where indexOf("__k_") matches at index 5 ("__k_" inside "abc__k__k_")!
    if (isValidRoomId('abc__k')) {
      const encoded = encodeStartAppParam({ roomId: 'abc__k', roomSecret: secret });
      const decoded = decodeStartAppParam(encoded);
      expect(decoded).toEqual({ roomId: 'abc__k', roomSecret: secret });
    } else {
      expect(() => encodeStartAppParam({ roomId: 'abc__k', roomSecret: secret })).toThrow();
    }
  });

  it('generates valid Base62 roomIds and 256-bit Base64URL secrets', () => {
    const id = generateRoomId();
    const secret = generateRoomSecret();
    expect(isValidRoomId(id)).toBe(true);
    expect(isValidRoomSecret(secret)).toBe(true);
    expect(fromBase64Url(secret).byteLength).toBe(32);
  });
});

describe('Persistent Ed25519 Identity & IndexedDB Persistence', () => {
  const createdStorages: KadrStorage[] = [];

  afterEach(() => {
    for (const s of createdStorages) {
      s.close();
    }
    createdStorages.length = 0;
  });

  it('generates Ed25519 identity, signs, verifies, rejects tampered payload/sig, and persists across IdentityManager instances', async () => {
    const dbName = `kadr_test_id_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const storage1 = createKadrStorage(dbName);
    createdStorages.push(storage1);

    const mgr1: IdentityManager = createIdentityManager(storage1);
    const id1 = await mgr1.initialize({ platform: 'web-pwa' });

    expect(storage1.isUsingMemoryFallback()).toBe(false);
    expect(id1.peerId).toMatch(/^k_[0-9a-f]{16}$/);
    expect(id1.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);

    const payload = new TextEncoder().encode('kadr:sync:v1:room42');
    const signature = await mgr1.signPayload(payload);
    expect(signature.byteLength).toBe(64);

    // Valid signature verifies
    expect(await mgr1.verifySignature(id1.publicKeyHex, payload, signature)).toBe(true);
    expect(await verifyEd25519Signature(id1.publicKeyHex, payload, signature)).toBe(true);

    // Tampered payload rejected
    const tamperedPayload = new Uint8Array(payload);
    tamperedPayload[0] ^= 0xff;
    expect(await verifyEd25519Signature(id1.publicKeyHex, tamperedPayload, signature)).toBe(false);

    // Tampered signature rejected
    const tamperedSig = new Uint8Array(signature);
    tamperedSig[10] ^= 0x01;
    expect(await verifyEd25519Signature(id1.publicKeyHex, payload, tamperedSig)).toBe(false);

    // Wrong public key rejected
    const wrongPubKey = '00'.repeat(32);
    expect(await verifyEd25519Signature(wrongPubKey, payload, signature)).toBe(false);

    // Update display name and verify persistence across a fresh storage + IdentityManager
    const renamed = await mgr1.updateDisplayName('Alexei Cinema');
    expect(renamed.displayName).toBe('Alexei Cinema');
    storage1.close();

    const storage2 = createKadrStorage(dbName);
    createdStorages.push(storage2);
    const mgr2 = createIdentityManager(storage2);
    const id2 = await mgr2.initialize({ platform: 'web-pwa' });

    expect(id2.peerId).toBe(id1.peerId);
    expect(id2.publicKeyHex).toBe(id1.publicKeyHex);
    expect(id2.displayName).toBe('Alexei Cinema');
    expect(await mgr2.verifySignature(id2.publicKeyHex, payload, signature)).toBe(true);
  });
});

describe('IndexedDB Storage (snapshots, recent_rooms, watch_history, device_preferences)', () => {
  const createdStorages: KadrStorage[] = [];

  afterEach(() => {
    for (const s of createdStorages) {
      s.close();
    }
    createdStorages.length = 0;
  });

  it('persists Lamport-monotonic room snapshots, recent rooms, watch history JSON/MD export, and device preferences', async () => {
    const dbName = `kadr_test_store_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const storage = createKadrStorage(dbName);
    createdStorages.push(storage);

    // 1. room_snapshots with Lamport monotonicity
    await storage.saveRoomSnapshot('roomA', 5, { seq: 5, playing: true } as never);
    await storage.saveRoomSnapshot('roomA', 3, { seq: 3, playing: false } as never); // stale, must be ignored
    const snap = await storage.getRoomSnapshot<{ seq: number; playing: boolean }>('roomA');
    expect(snap?.lamportCounter).toBe(5);
    expect(snap?.snapshot).toEqual({ seq: 5, playing: true });

    await storage.saveRoomSnapshot('roomA', 6, { seq: 6, playing: false } as never);
    const snap2 = await storage.getRoomSnapshot<{ seq: number; playing: boolean }>('roomA');
    expect(snap2?.lamportCounter).toBe(6);
    expect(snap2?.snapshot.playing).toBe(false);

    // 2. recent_rooms sorted by lastJoinedAt desc
    const r1: RecentRoomRecord = {
      roomId: 'roomOld',
      roomSecret: generateRoomSecret(),
      title: 'Old Movie',
      lastJoinedAt: 1000,
    };
    const r2: RecentRoomRecord = {
      roomId: 'roomNew',
      roomSecret: generateRoomSecret(),
      title: 'New Stream',
      lastJoinedAt: 2000,
    };
    await storage.upsertRecentRoom(r1);
    await storage.upsertRecentRoom(r2);
    const recent = await storage.listRecentRooms();
    expect(recent.map((r) => r.roomId)).toEqual(['roomNew', 'roomOld']);

    // 3. watch_history + JSON & Markdown export
    const h1: StoredWatchHistoryEntry = {
      id: 'wh-1',
      roomId: 'roomA',
      playedAtMs: Date.UTC(2026, 5, 10, 18, 30, 0),
      addedByName: 'Masha',
      media: {
        providerId: 'youtube',
        sourceId: 'dQw4w9WgXcQ',
        canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        originalInput: 'https://youtu.be/dQw4w9WgXcQ',
        title: 'Test | Pipe Title',
        durationSeconds: 213,
        aspectHint: '16:9',
      },
    };
    await storage.addWatchHistoryEntry(h1);

    const exportedJson = await storage.exportWatchHistoryJson({ roomId: 'roomA' });
    const parsedJson = JSON.parse(exportedJson) as {
      schema: string;
      count: number;
      entries: StoredWatchHistoryEntry[];
    };
    expect(parsedJson.schema).toBe('kadr.watch_history.v1');
    expect(parsedJson.count).toBe(1);
    expect(parsedJson.entries[0].media.sourceId).toBe('dQw4w9WgXcQ');

    const exportedMd = await storage.exportWatchHistoryMarkdown({ roomId: 'roomA' });
    expect(exportedMd).toContain('# Kadr Watch History');
    expect(exportedMd).toContain('Test \\| Pipe Title');
    expect(exportedMd).toContain('03:33');
    expect(exportedMd).toContain('Masha');
    expect(exportedMd).toContain('youtube');

    // 4. device_preferences
    await storage.saveDevicePreferences({
      accentPreset: 'cyan',
      bluetoothOffsetMs: 175,
      autoDuckingEnabled: true,
    });
    const prefs = await storage.getDevicePreferences<{
      accentPreset: string;
      bluetoothOffsetMs: number;
      autoDuckingEnabled: boolean;
    }>();
    expect(prefs).toEqual({
      accentPreset: 'cyan',
      bluetoothOffsetMs: 175,
      autoDuckingEnabled: true,
    });
  });
});
