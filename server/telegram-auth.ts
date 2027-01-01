import crypto from 'node:crypto';
import type { TelegramInitDataVerificationResult } from './types';

const TELEGRAM_HMAC_KEY_DOMAIN = 'WebAppData';
const DEFAULT_MAX_AGE_SECONDS = 86_400; // 24 hours
const MAX_FUTURE_SKEW_SECONDS = 300; // 5 minutes
const HEX_64_PATTERN = /^[0-9a-f]{64}$/i;

export interface VerifyTelegramInitDataOptions {
  readonly maxAgeSeconds?: number;
  readonly nowUnixSeconds?: number;
}

interface ParsedTelegramUser {
  readonly id?: unknown;
  readonly username?: unknown;
  readonly first_name?: unknown;
}

/**
 * Cryptographically verifies Telegram Mini App `window.Telegram.WebApp.initData`
 * using HMAC-SHA256 per Telegram WebApp specification:
 *   secret_key = HMAC_SHA256("WebAppData", botToken)
 *   expected   = HMAC_SHA256(secret_key, sorted key=value lines joined by "\n")
 * Uses constant-time comparison via `crypto.timingSafeEqual`.
 */
export function verifyTelegramInitData(
  initDataRaw: string,
  botToken: string,
  options: VerifyTelegramInitDataOptions = {}
): TelegramInitDataVerificationResult {
  if (!botToken || botToken.trim().length === 0) {
    return { valid: false, reason: 'Telegram bot token is not configured' };
  }
  if (!initDataRaw || initDataRaw.trim().length === 0) {
    return { valid: false, reason: 'Missing initData payload' };
  }

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(initDataRaw);
  } catch {
    return { valid: false, reason: 'Malformed initData query string' };
  }

  const providedHash = params.get('hash');
  if (!providedHash || !HEX_64_PATTERN.test(providedHash)) {
    return { valid: false, reason: 'Missing or invalid initData hash' };
  }

  const pairs: Array<[string, string]> = [];
  for (const [key, value] of params.entries()) {
    if (key === 'hash') continue;
    pairs.push([key, value]);
  }
  if (pairs.length === 0) {
    return { valid: false, reason: 'Empty initData parameter set' };
  }

  pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = pairs.map(([key, value]) => `${key}=${value}`).join('\n');

  const secretKey = crypto
    .createHmac('sha256', TELEGRAM_HMAC_KEY_DOMAIN)
    .update(botToken)
    .digest();

  const computedHash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest();

  const providedHashBytes = Buffer.from(providedHash, 'hex');
  if (
    providedHashBytes.byteLength !== computedHash.byteLength ||
    !crypto.timingSafeEqual(computedHash, providedHashBytes)
  ) {
    return { valid: false, reason: 'HMAC signature mismatch' };
  }

  const authDateRaw = params.get('auth_date');
  const authDate = authDateRaw !== null ? Number.parseInt(authDateRaw, 10) : Number.NaN;
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { valid: false, reason: 'Missing or invalid auth_date' };
  }

  const nowSeconds = options.nowUnixSeconds ?? Math.floor(Date.now() / 1000);
  const maxAgeSeconds = options.maxAgeSeconds ?? DEFAULT_MAX_AGE_SECONDS;
  if (authDate > nowSeconds + MAX_FUTURE_SKEW_SECONDS) {
    return { valid: false, reason: 'auth_date is in the future' };
  }
  if (maxAgeSeconds > 0 && nowSeconds - authDate > maxAgeSeconds) {
    return { valid: false, reason: 'initData has expired' };
  }

  let userId: number | undefined;
  let username: string | undefined;
  let firstName: string | undefined;

  const userJson = params.get('user');
  if (userJson) {
    try {
      const parsed = JSON.parse(userJson) as ParsedTelegramUser;
      if (typeof parsed.id === 'number' && Number.isSafeInteger(parsed.id)) {
        userId = parsed.id;
      }
      if (typeof parsed.username === 'string' && parsed.username.length > 0) {
        username = parsed.username;
      }
      if (typeof parsed.first_name === 'string' && parsed.first_name.length > 0) {
        firstName = parsed.first_name;
      }
    } catch {
      return { valid: false, reason: 'Malformed user JSON in initData' };
    }
  }

  return {
    valid: true,
    userId,
    username,
    firstName,
    authDate,
  };
}

/**
 * Produces a valid Telegram WebApp `initData` query string signed with `botToken`.
 * Useful for integration tests and local TMA simulation.
 */
export function signTelegramInitData(
  fields: Readonly<Record<string, string>>,
  botToken: string
): string {
  const entries = Object.entries(fields)
    .filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const dataCheckString = entries.map(([key, value]) => `${key}=${value}`).join('\n');
  const secretKey = crypto
    .createHmac('sha256', TELEGRAM_HMAC_KEY_DOMAIN)
    .update(botToken)
    .digest();
  const hash = crypto
    .createHmac('sha256', secretKey)
    .update(dataCheckString)
    .digest('hex');

  const params = new URLSearchParams();
  for (const [key, value] of entries) {
    params.set(key, value);
  }
  params.set('hash', hash);
  return params.toString();
}
