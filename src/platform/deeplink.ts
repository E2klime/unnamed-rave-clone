import { DEFAULT_TMA_APP, DEFAULT_TMA_BOT } from '../config';
import type { RoomInvitePayload, RoomShareLinks, ShareLinkOptions } from './types';

/**
 * Cross-platform room deep-link codec ensuring strict parity between:
 *   - Web PWA URL:      https://<domain>/r/<roomId>#k=<secretB64Url>
 *   - Telegram TMA URL: https://t.me/<bot>/<app>?startapp=r_<roomId>__k_<secretB64Url>
 *
 * Telegram's `startapp` parameter strictly allows only `[A-Za-z0-9_-]`
 * up to 512 bytes (no `#`, `+`, `/`, or `=` padding).
 */

export const TMA_STARTAPP_MAX_BYTES = 512;
export const TMA_STARTAPP_PATTERN = /^[A-Za-z0-9_-]{1,512}$/;
export const BASE64URL_UNPADDED_PATTERN = /^[A-Za-z0-9_-]+$/;
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;

const STARTAPP_PREFIX = 'r_';
const STARTAPP_DELIMITER = '__k_';
const BASE62_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const textEncoder = new TextEncoder();

function getCrypto(): Crypto {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    return globalThis.crypto;
  }
  throw new Error('Web Crypto API (crypto.getRandomValues) is unavailable in this environment');
}

/**
 * Encode raw bytes to unpadded Base64URL (`[A-Za-z0-9_-]`, no `=`, `+`, `/`).
 */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Decode strictly unpadded Base64URL into raw bytes.
 * Rejects standard Base64 (`+`, `/`), padding (`=`), or whitespace.
 */
export function fromBase64Url(input: string): Uint8Array {
  if (!input || !BASE64URL_UNPADDED_PATTERN.test(input)) {
    throw new Error('Invalid unpadded Base64URL string');
  }
  const remainder = input.length % 4;
  if (remainder === 1) {
    throw new Error('Invalid Base64URL length');
  }
  const padded = remainder === 0 ? input : input + '='.repeat(4 - remainder);
  const base64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Verify a Telegram `startapp` payload against Telegram's strict charset and 512-byte limit.
 */
export function isValidStartAppParam(param: string): boolean {
  if (typeof param !== 'string' || param.length === 0) {
    return false;
  }
  if (!TMA_STARTAPP_PATTERN.test(param)) {
    return false;
  }
  return textEncoder.encode(param).byteLength <= TMA_STARTAPP_MAX_BYTES;
}

/**
 * Verify a room ID is safe across both Web paths and Telegram `startapp` encoding.
 * Rejects any `__` sequence so `r_<roomId>__k_<roomSecret>` can never split ambiguously.
 */
export function isValidRoomId(roomId: string): boolean {
  return (
    typeof roomId === 'string' &&
    ROOM_ID_PATTERN.test(roomId) &&
    !roomId.includes('__')
  );
}

/**
 * Verify an unpadded Base64URL room secret decodes cleanly and meets minimum entropy (8+ bytes).
 */
export function isValidRoomSecret(roomSecret: string): boolean {
  if (typeof roomSecret !== 'string' || !BASE64URL_UNPADDED_PATTERN.test(roomSecret)) {
    return false;
  }
  try {
    const decoded = fromBase64Url(roomSecret);
    return decoded.byteLength >= 8 && decoded.byteLength <= 128;
  } catch {
    return false;
  }
}

/**
 * Generate a cryptographically random URL-safe room ID (12 Base62 chars, ~71 bits).
 * Uses Base62 so it can never contain `__k_` while satisfying `[A-Za-z0-9_-]`.
 */
export function generateRoomId(length = 12): string {
  const cryptoApi = getCrypto();
  const alphabetLen = BASE62_ALPHABET.length;
  const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen;
  let result = '';
  const buf = new Uint8Array(length * 2);

  while (result.length < length) {
    cryptoApi.getRandomValues(buf);
    for (let i = 0; i < buf.length && result.length < length; i += 1) {
      const value = buf[i];
      if (value < maxUnbiased) {
        result += BASE62_ALPHABET[value % alphabetLen];
      }
    }
  }
  return result;
}

/**
 * Generate a 256-bit (32-byte) room secret encoded as unpadded Base64URL (43 chars).
 */
export function generateRoomSecret(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  getCrypto().getRandomValues(bytes);
  return toBase64Url(bytes);
}

/**
 * Create a fresh room invite pair (`roomId` + 256-bit unpadded Base64URL `roomSecret`).
 */
export function createRoomInvite(): RoomInvitePayload {
  return {
    roomId: generateRoomId(),
    roomSecret: generateRoomSecret(32),
  };
}

/**
 * Encode `{ roomId, roomSecret }` into a Telegram-safe `startapp` payload:
 *   `r_<roomId>__k_<secretB64Url>`
 * Throws if validation fails or byte length exceeds 512 bytes.
 */
export function encodeStartAppParam(invite: RoomInvitePayload): string {
  const { roomId, roomSecret } = invite;
  if (!isValidRoomId(roomId)) {
    throw new Error(`Invalid roomId for startapp encoding: "${roomId}"`);
  }
  if (!isValidRoomSecret(roomSecret)) {
    throw new Error('Invalid unpadded Base64URL room secret');
  }
  const payload = `${STARTAPP_PREFIX}${roomId}${STARTAPP_DELIMITER}${roomSecret}`;
  if (!isValidStartAppParam(payload)) {
    throw new Error(
      `Encoded startapp payload exceeds ${TMA_STARTAPP_MAX_BYTES} bytes or contains forbidden characters`
    );
  }
  return payload;
}

/**
 * Decode a Telegram `startapp` payload (`r_<roomId>__k_<secretB64Url>`).
 * Returns `null` if invalid or out of spec.
 */
export function decodeStartAppParam(param: string | null | undefined): RoomInvitePayload | null {
  if (!param || !isValidStartAppParam(param)) {
    return null;
  }
  if (!param.startsWith(STARTAPP_PREFIX)) {
    return null;
  }
  const delimIndex = param.indexOf(STARTAPP_DELIMITER, STARTAPP_PREFIX.length);
  if (delimIndex === -1) {
    return null;
  }
  const roomId = param.slice(STARTAPP_PREFIX.length, delimIndex);
  const roomSecret = param.slice(delimIndex + STARTAPP_DELIMITER.length);

  if (!isValidRoomId(roomId) || !isValidRoomSecret(roomSecret)) {
    return null;
  }
  return { roomId, roomSecret };
}

/**
 * Build the canonical Web PWA invite URL:
 *   `https://<domain>/r/<roomId>#k=<secretB64Url>`
 */
export function buildWebInviteUrl(invite: RoomInvitePayload, origin?: string): string {
  // Validate via encodeStartAppParam to enforce strict cross-platform parity.
  encodeStartAppParam(invite);

  const resolvedOrigin =
    origin ??
    (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'https://kadr.app');

  const normalizedOrigin = resolvedOrigin.replace(/\/+$/g, '');
  return `${normalizedOrigin}/r/${invite.roomId}#k=${invite.roomSecret}`;
}

/**
 * Build the canonical Telegram Mini App invite URL:
 *   `https://t.me/<bot>/<app>?startapp=r_<roomId>__k_<secretB64Url>`
 */
export function buildTelegramInviteUrl(
  invite: RoomInvitePayload,
  botUsername: string = DEFAULT_TMA_BOT,
  appShortName: string | undefined = DEFAULT_TMA_APP
): string {
  const payload = encodeStartAppParam(invite);
  const cleanBot = botUsername.trim().replace(/^@/, '').replace(/^\/+|\/+$/g, '');
  if (!cleanBot) {
    throw new Error('Telegram bot username is required to build a TMA invite URL');
  }
  const cleanApp = appShortName?.trim().replace(/^\/+|\/+$/g, '');
  const base = cleanApp ? `https://t.me/${cleanBot}/${cleanApp}` : `https://t.me/${cleanBot}`;
  return `${base}?startapp=${payload}`;
}

/**
 * Build both Web and Telegram share links + startapp payload in one call.
 */
export function buildRoomShareLinks(
  invite: RoomInvitePayload,
  options?: ShareLinkOptions
): RoomShareLinks {
  const startAppParam = encodeStartAppParam(invite);
  const webUrl = buildWebInviteUrl(invite, options?.webOrigin);
  const telegramUrl = buildTelegramInviteUrl(
    invite,
    options?.tmaBot ?? DEFAULT_TMA_BOT,
    options?.tmaApp !== undefined ? options.tmaApp : DEFAULT_TMA_APP
  );
  return {
    webUrl,
    telegramUrl,
    startAppParam,
  };
}

export interface LocationLike {
  pathname: string;
  hash: string;
  search?: string;
}

/**
 * Parse a Web location (`/r/<roomId>#k=<secret>`) or query fallback (`?startapp=...` / `?tgWebAppStartParam=...`).
 */
export function parseWebLocation(locationOrUrl: string | LocationLike): RoomInvitePayload | null {
  let pathname: string;
  let hash: string;
  let search: string;

  if (typeof locationOrUrl === 'string') {
    try {
      const parsed = new URL(locationOrUrl, 'https://kadr.local');
      pathname = parsed.pathname;
      hash = parsed.hash;
      search = parsed.search;
    } catch {
      return null;
    }
  } else {
    pathname = locationOrUrl.pathname ?? '';
    hash = locationOrUrl.hash ?? '';
    search = locationOrUrl.search ?? '';
  }

  // 1. Canonical Web route: /r/<roomId>#k=<secretB64Url>
  const pathMatch = pathname.match(/\/r\/([A-Za-z0-9_-]{3,64})\/?$/);
  if (pathMatch) {
    const roomId = pathMatch[1];
    const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
    const roomSecret = hashParams.get('k');
    if (roomSecret && isValidRoomId(roomId) && isValidRoomSecret(roomSecret)) {
      const candidate: RoomInvitePayload = { roomId, roomSecret };
      try {
        encodeStartAppParam(candidate);
        return candidate;
      } catch {
        return null;
      }
    }
  }

  // 2. Query fallback for TMA web launches (`?startapp=...` or `?tgWebAppStartParam=...`)
  if (search) {
    const searchParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    const startParam = searchParams.get('startapp') ?? searchParams.get('tgWebAppStartParam');
    if (startParam) {
      return decodeStartAppParam(startParam);
    }
  }

  // 3. Hash fallback for `#tgWebAppStartParam=...`
  if (hash) {
    const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
    const startParam = hashParams.get('tgWebAppStartParam') ?? hashParams.get('startapp');
    if (startParam) {
      return decodeStartAppParam(startParam);
    }
  }

  return null;
}

/**
 * Parse any supported room invite format:
 *   - Web invite URL (`https://<domain>/r/<roomId>#k=<secret>`)
 *   - Telegram TMA invite URL (`https://t.me/<bot>/<app>?startapp=r_<roomId>__k_<secret>`)
 *   - Relative route (`/r/<roomId>#k=<secret>`)
 *   - Raw `startapp` payload (`r_<roomId>__k_<secret>`)
 */
export function parseInviteLink(input: string): RoomInvitePayload | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith(STARTAPP_PREFIX) && !trimmed.includes('/') && !trimmed.includes(':')) {
    return decodeStartAppParam(trimmed);
  }

  return parseWebLocation(trimmed);
}
