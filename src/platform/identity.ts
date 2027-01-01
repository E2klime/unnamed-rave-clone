import { ed25519 } from '@noble/curves/ed25519';
import {
  kadrStorage,
  type KadrStorage,
  type StoredIdentityRecord,
  type StoredTelegramUserBinding,
} from './storage';
import type { PeerIdentity, PlatformKind } from './types';

const MAX_DISPLAY_NAME_LENGTH = 40;

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hex string');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Deterministic OKLCH avatar hue angle [0, 360) derived via FNV-1a from peer key.
 */
export function computeAvatarHue(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 360;
}

/**
 * Extract 1–2 crisp initials from Latin or Cyrillic display names.
 */
export function computeInitials(displayName: string): string {
  const trimmed = displayName.trim().replace(/\s+/g, ' ');
  if (!trimmed) {
    return 'KD';
  }
  const parts = trimmed.split(' ').filter(Boolean);
  if (parts.length >= 2) {
    const first = Array.from(parts[0])[0] ?? '';
    const second = Array.from(parts[1])[0] ?? '';
    return (first + second).toUpperCase();
  }
  const chars = Array.from(parts[0]);
  return chars.slice(0, 2).join('').toUpperCase();
}

/**
 * Normalize user-edited display names safely.
 */
export function sanitizeDisplayName(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DISPLAY_NAME_LENGTH);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function derivePeerIdFromPublicKey(publicKeyHex: string): string {
  return `k_${publicKeyHex.slice(0, 16).toLowerCase()}`;
}

function buildTelegramDisplayName(user: StoredTelegramUserBinding): string {
  const parts = [user.firstName, user.lastName].filter(
    (segment): segment is string => Boolean(segment && segment.trim())
  );
  if (parts.length > 0) {
    return parts.join(' ').trim();
  }
  if (user.username) {
    return user.username.replace(/^@/, '');
  }
  return `User ${user.id}`;
}

/**
 * Standalone Ed25519 signature verification against a peer's hex public key.
 */
export async function verifyEd25519Signature(
  publicKeyHex: string,
  payload: Uint8Array,
  signature: Uint8Array
): Promise<boolean> {
  try {
    const publicKey = hexToBytes(publicKeyHex);
    if (publicKey.byteLength !== 32 || signature.byteLength !== 64) {
      return false;
    }
    return ed25519.verify(signature, payload, publicKey);
  } catch {
    return false;
  }
}

export interface IdentityRuntimeContext {
  readonly platform: PlatformKind;
  readonly telegramUser?: StoredTelegramUserBinding;
  readonly telegramInitDataRaw?: string;
  readonly isVerifiedTelegram?: boolean;
}

/**
 * Manages the local persistent Ed25519 peer identity cached in IndexedDB.
 */
export class IdentityManager {
  private readonly storage: KadrStorage;
  private cachedRecord: StoredIdentityRecord | null = null;
  private runtimeContext: IdentityRuntimeContext = { platform: 'web-pwa' };

  constructor(storage: KadrStorage = kadrStorage) {
    this.storage = storage;
  }

  private toPeerIdentity(record: StoredIdentityRecord): PeerIdentity {
    const tg = this.runtimeContext.telegramUser ?? record.telegramUser;
    return {
      peerId: record.peerId,
      publicKeyHex: record.publicKeyHex,
      displayName: record.displayName,
      username: tg?.username,
      avatarUrl: tg?.photoUrl,
      avatarHue: record.avatarHue,
      telegramUserId: tg?.id,
      telegramInitDataRaw: this.runtimeContext.telegramInitDataRaw,
      isVerifiedTelegram: Boolean(this.runtimeContext.isVerifiedTelegram),
      languageCode: tg?.languageCode,
      platform: this.runtimeContext.platform,
    };
  }

  private async ensureRecord(): Promise<StoredIdentityRecord> {
    if (this.cachedRecord) {
      return this.cachedRecord;
    }

    const existing = await this.storage.getIdentity();
    if (
      existing &&
      existing.publicKeyHex &&
      existing.privateKeyHex &&
      existing.publicKeyHex.length === 64 &&
      existing.privateKeyHex.length === 64
    ) {
      // Merge fresh Telegram metadata if launched inside Telegram Mini App.
      const tg = this.runtimeContext.telegramUser;
      if (tg) {
        const shouldAdoptTgName =
          !existing.telegramUser && /^Viewer\s+[0-9A-F]{4}$/i.test(existing.displayName);
        const nextName = shouldAdoptTgName
          ? sanitizeDisplayName(buildTelegramDisplayName(tg), existing.displayName)
          : existing.displayName;
        const merged: StoredIdentityRecord = {
          ...existing,
          displayName: nextName,
          initials: computeInitials(nextName),
          telegramUser: tg,
          updatedAt: Date.now(),
        };
        this.cachedRecord = merged;
        await this.storage.saveIdentity(merged);
        return merged;
      }

      this.cachedRecord = existing;
      return existing;
    }

    const privateKeyBytes = ed25519.utils.randomPrivateKey();
    const publicKeyBytes = ed25519.getPublicKey(privateKeyBytes);
    const privateKeyHex = bytesToHex(privateKeyBytes);
    const publicKeyHex = bytesToHex(publicKeyBytes);
    const peerId = derivePeerIdFromPublicKey(publicKeyHex);
    const avatarHue = computeAvatarHue(publicKeyHex);

    const tg = this.runtimeContext.telegramUser;
    const defaultFallbackName = `Viewer ${publicKeyHex.slice(0, 4).toUpperCase()}`;
    const initialName = tg
      ? sanitizeDisplayName(buildTelegramDisplayName(tg), defaultFallbackName)
      : defaultFallbackName;

    const now = Date.now();
    const created: StoredIdentityRecord = {
      id: 'local',
      peerId,
      publicKeyHex,
      privateKeyHex,
      displayName: initialName,
      avatarHue,
      initials: computeInitials(initialName),
      telegramUser: tg,
      createdAt: now,
      updatedAt: now,
    };

    this.cachedRecord = created;
    await this.storage.saveIdentity(created);
    return created;
  }

  async initialize(context: IdentityRuntimeContext): Promise<PeerIdentity> {
    this.runtimeContext = { ...context };
    const record = await this.ensureRecord();
    return this.toPeerIdentity(record);
  }

  async getIdentity(): Promise<PeerIdentity> {
    const record = await this.ensureRecord();
    return this.toPeerIdentity(record);
  }

  async getInitials(): Promise<string> {
    const record = await this.ensureRecord();
    return record.initials;
  }

  async updateDisplayName(nextName: string): Promise<PeerIdentity> {
    const current = await this.ensureRecord();
    const sanitized = sanitizeDisplayName(nextName, current.displayName);
    const updated: StoredIdentityRecord = {
      ...current,
      displayName: sanitized,
      initials: computeInitials(sanitized),
      updatedAt: Date.now(),
    };
    this.cachedRecord = updated;
    await this.storage.saveIdentity(updated);
    return this.toPeerIdentity(updated);
  }

  async bindTelegramUser(
    user: StoredTelegramUserBinding,
    options?: { initDataRaw?: string; isVerifiedTelegram?: boolean; adoptDisplayName?: boolean }
  ): Promise<PeerIdentity> {
    this.runtimeContext = {
      ...this.runtimeContext,
      telegramUser: user,
      telegramInitDataRaw: options?.initDataRaw ?? this.runtimeContext.telegramInitDataRaw,
      isVerifiedTelegram: options?.isVerifiedTelegram ?? this.runtimeContext.isVerifiedTelegram,
    };
    const current = await this.ensureRecord();
    const nextName = options?.adoptDisplayName
      ? sanitizeDisplayName(buildTelegramDisplayName(user), current.displayName)
      : current.displayName;
    const updated: StoredIdentityRecord = {
      ...current,
      displayName: nextName,
      initials: computeInitials(nextName),
      telegramUser: user,
      updatedAt: Date.now(),
    };
    this.cachedRecord = updated;
    await this.storage.saveIdentity(updated);
    return this.toPeerIdentity(updated);
  }

  async signPayload(bytes: Uint8Array): Promise<Uint8Array> {
    const record = await this.ensureRecord();
    const privateKey = hexToBytes(record.privateKeyHex);
    return ed25519.sign(bytes, privateKey);
  }

  async signPayloadHex(bytes: Uint8Array): Promise<string> {
    const sig = await this.signPayload(bytes);
    return bytesToHex(sig);
  }

  async verifySignature(
    publicKeyHex: string,
    bytes: Uint8Array,
    signature: Uint8Array
  ): Promise<boolean> {
    return verifyEd25519Signature(publicKeyHex, bytes, signature);
  }
}

export function createIdentityManager(storage?: KadrStorage): IdentityManager {
  return new IdentityManager(storage);
}

export const defaultIdentityManager = createIdentityManager(kadrStorage);
