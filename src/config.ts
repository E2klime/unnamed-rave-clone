import type { ProviderId } from './providers/types';
import type { AccentPresetId } from './theme/tokens';
import type { TransportId } from './transport/types';

export const PRODUCT_NAME = 'Kadr' as const;

export const APP_LOCALES = ['en', 'ru'] as const;
export type AppLocale = (typeof APP_LOCALES)[number];
export type LocalePreference = AppLocale | 'auto';

export const DEFAULT_LOCALE: LocalePreference = 'auto';

export const ACCENT_PRESETS: readonly AccentPresetId[] = [
  'crimson',
  'cobalt',
  'cyan',
  'amber',
  'emerald',
  'plum',
  'custom',
] as const;

export const DEFAULT_ACCENT: AccentPresetId = 'crimson';

export type SignalingMode = 'hybrid' | 'serverless' | 'micro-ws';
export const SIGNALING_MODE: SignalingMode = 'hybrid';

export const NEUTRAL_TRANSPORTS: readonly TransportId[] = [
  'webrtc-dc',
  'nostr-e2ee',
  'matrix-optional',
  'twitch-irc-overlay',
] as const;

export const STARTER_PROVIDERS: readonly ProviderId[] = [
  'youtube',
  'twitch',
  'vkvideo',
  'rutube',
  'direct-media',
  'local-file',
  'vimeo',
  'okru',
] as const;

export const DEFAULT_NOSTR_RELAYS = [
  'wss://relay.damus.io',
  'wss://nos.lol',
  'wss://relay.primal.net',
] as const;

export const DEFAULT_WEBTORRENT_TRACKERS = [
  'wss://tracker.openwebtorrent.com',
  'wss://tracker.btorrent.xyz',
] as const;

export const DEFAULT_STUN_SERVERS = [
  'stun:stun.l.google.com:19302',
  'stun:stun.cloudflare.com:3478',
] as const;

export const DEFAULT_SIGNALING_URL = 'ws://localhost:8787/ws' as const;

export const DEFAULT_TMA_BOT = 'kadr_watch_bot' as const;
export const DEFAULT_TMA_APP = 'app' as const;
