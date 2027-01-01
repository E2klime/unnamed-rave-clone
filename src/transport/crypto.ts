import type { DerivedRoomKeys, EncryptedPayload } from './types';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const HKDF_SALT_PREFIX = 'kadr:v1:room:';
const HKDF_INFO_TOPIC = 'kadr:v1:public-topic';
const HKDF_INFO_CIPHER = 'kadr:v1:aes-256-gcm-key';
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function getSubtleCrypto(): SubtleCrypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle) {
    throw new Error('Web Crypto API (crypto.subtle) is unavailable in this environment');
  }
  return cryptoObj.subtle;
}

/**
 * Copies a Uint8Array view into a fresh ArrayBuffer-backed Uint8Array
 * for strict TypeScript 5.7+ BufferSource compatibility.
 */
export function toStrictBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export function utf8ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const encoded = textEncoder.encode(value);
  return toStrictBytes(encoded);
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hexadecimal string');
  }
  const out = new Uint8Array(new ArrayBuffer(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  const b64 = globalThis.btoa(binary);
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);
  const binary = globalThis.atob(padded);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeSecretMaterial(secretB64Url: string): Uint8Array<ArrayBuffer> {
  const trimmed = secretB64Url.trim();
  if (!trimmed) {
    throw new Error('Room secret cannot be empty');
  }
  if (trimmed.length >= 4 && BASE64URL_PATTERN.test(trimmed)) {
    try {
      const decoded = base64UrlToBytes(trimmed);
      if (decoded.byteLength > 0) {
        return decoded;
      }
    } catch {
      // Fallback to raw UTF-8 bytes if secret is not valid base64url
    }
  }
  return utf8ToBytes(trimmed);
}

/**
 * Derives two cryptographically independent keys from (roomId, secretB64Url)
 * using Web Crypto HKDF-SHA256:
 *  - publicTopicId: 64-char hex opaque discovery topic (reveals no secret)
 *  - cipherKey: AES-256-GCM 256-bit CryptoKey for authenticated E2EE payloads
 */
export async function deriveRoomKeys(
  roomId: string,
  secretB64Url: string
): Promise<DerivedRoomKeys> {
  const subtle = getSubtleCrypto();
  const ikm = decodeSecretMaterial(secretB64Url);
  const salt = utf8ToBytes(`${HKDF_SALT_PREFIX}${roomId}`);

  const baseKey = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);

  const [topicBits, cipherBits] = await Promise.all([
    subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: utf8ToBytes(HKDF_INFO_TOPIC),
      },
      baseKey,
      256
    ),
    subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: utf8ToBytes(HKDF_INFO_CIPHER),
      },
      baseKey,
      256
    ),
  ]);

  const topicBytes = new Uint8Array(topicBits);
  const rawCipherKeyBytes = toStrictBytes(new Uint8Array(cipherBits));

  const cipherKey = await subtle.importKey(
    'raw',
    rawCipherKeyBytes,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );

  return {
    roomId,
    publicTopicId: bytesToHex(topicBytes),
    cipherKey,
    rawCipherKeyBytes,
  };
}

/**
 * Encrypts a JSON-serializable value using AES-256-GCM with a fresh random 96-bit IV.
 */
export async function encryptPayload<T>(
  cipherKey: CryptoKey,
  data: T,
  aad?: string
): Promise<EncryptedPayload> {
  const subtle = getSubtleCrypto();
  const iv = new Uint8Array(new ArrayBuffer(12));
  globalThis.crypto.getRandomValues(iv);

  const plaintext = utf8ToBytes(JSON.stringify(data));
  const aadBytes = aad !== undefined ? utf8ToBytes(aad) : undefined;

  const params: AesGcmParams = aadBytes
    ? { name: 'AES-GCM', iv, additionalData: aadBytes, tagLength: 128 }
    : { name: 'AES-GCM', iv, tagLength: 128 };

  const ciphertext = await subtle.encrypt(params, cipherKey, plaintext);
  const ctBytes = new Uint8Array(ciphertext);

  return {
    v: 1,
    iv: bytesToBase64Url(iv),
    ct: bytesToBase64Url(ctBytes),
    ...(aadBytes ? { aad: bytesToBase64Url(aadBytes) } : {}),
  };
}

/**
 * Decrypts and authenticates an AES-256-GCM EncryptedPayload.
 * Throws if ciphertext, IV, auth tag, or AAD fails verification.
 */
export async function decryptPayload<T = unknown>(
  cipherKey: CryptoKey,
  encrypted: EncryptedPayload,
  expectedAad?: string
): Promise<T> {
  if (!isEncryptedPayload(encrypted)) {
    throw new Error('Malformed encrypted payload');
  }

  const subtle = getSubtleCrypto();
  const iv = base64UrlToBytes(encrypted.iv);
  if (iv.byteLength !== 12) {
    throw new Error('Invalid AES-GCM IV length');
  }
  const ct = base64UrlToBytes(encrypted.ct);

  let aadBytes: Uint8Array<ArrayBuffer> | undefined;
  if (expectedAad !== undefined) {
    aadBytes = utf8ToBytes(expectedAad);
    const expectedAadB64 = bytesToBase64Url(aadBytes);
    if (encrypted.aad !== expectedAadB64) {
      throw new Error('AES-GCM AAD mismatch');
    }
  } else if (encrypted.aad !== undefined) {
    aadBytes = base64UrlToBytes(encrypted.aad);
  }

  const params: AesGcmParams = aadBytes
    ? { name: 'AES-GCM', iv, additionalData: aadBytes, tagLength: 128 }
    : { name: 'AES-GCM', iv, tagLength: 128 };

  const decrypted = await subtle.decrypt(params, cipherKey, ct);
  const jsonText = bytesToUtf8(new Uint8Array(decrypted));
  return JSON.parse(jsonText) as T;
}

export function isEncryptedPayload(value: unknown): value is EncryptedPayload {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.v === 1 &&
    typeof candidate.iv === 'string' &&
    candidate.iv.length > 0 &&
    typeof candidate.ct === 'string' &&
    candidate.ct.length > 0 &&
    (candidate.aad === undefined || typeof candidate.aad === 'string')
  );
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const subtle = getSubtleCrypto();
  const bytes = typeof input === 'string' ? utf8ToBytes(input) : toStrictBytes(input);
  const digest = await subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Generates a cryptographically random 128-bit Base64URL message ID.
 */
export function generateMessageId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

/**
 * Derives a 20-byte binary-safe string (Latin-1 / 40-char hex) info_hash
 * for WebTorrent WSS tracker discovery from the 64-char HKDF publicTopicId.
 */
export function deriveTrackerInfoHashHex(publicTopicId: string): string {
  const clean = publicTopicId.trim().toLowerCase();
  if (clean.length < 40 || !/^[0-9a-f]+$/.test(clean)) {
    throw new Error('publicTopicId must be at least 40 hex characters');
  }
  return clean.slice(0, 40);
}
