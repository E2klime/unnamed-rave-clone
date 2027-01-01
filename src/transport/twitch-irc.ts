import type { RelayHealth, StreamChatMessage } from './types';

export const TWITCH_IRC_WS_URL = 'wss://irc-ws.chat.twitch.tv:443';

export interface ParsedIrcMessage {
  readonly tags: Record<string, string>;
  readonly prefix: string | null;
  readonly command: string;
  readonly params: readonly string[];
  readonly trailing: string | null;
}

const IRC_TAG_UNESCAPE_MAP: Record<string, string> = {
  ':': ';',
  s: ' ',
  '\\': '\\',
  r: '\r',
  n: '\n',
};

export function unescapeIrcTagValue(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!;
      out += IRC_TAG_UNESCAPE_MAP[next] ?? next;
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Parses a single IRCv3 line including optional `@tags`, `:prefix`, `COMMAND`,
 * space-separated params, and `:trailing` message body.
 */
export function parseIrcLine(rawLine: string): ParsedIrcMessage | null {
  let line = rawLine.replace(/\r?\n$/, '');
  if (!line) return null;

  const tags: Record<string, string> = {};
  let cursor = 0;

  if (line.startsWith('@')) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) return null;
    const rawTags = line.slice(1, spaceIdx).split(';');
    for (const pair of rawTags) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) {
        if (pair) tags[pair] = '';
      } else {
        const key = pair.slice(0, eqIdx);
        const val = pair.slice(eqIdx + 1);
        if (key) tags[key] = unescapeIrcTagValue(val);
      }
    }
    cursor = spaceIdx + 1;
  }

  while (cursor < line.length && line[cursor] === ' ') cursor += 1;

  let prefix: string | null = null;
  if (line[cursor] === ':') {
    const spaceIdx = line.indexOf(' ', cursor);
    if (spaceIdx === -1) return null;
    prefix = line.slice(cursor + 1, spaceIdx);
    cursor = spaceIdx + 1;
  }

  while (cursor < line.length && line[cursor] === ' ') cursor += 1;
  if (cursor >= line.length) return null;

  let trailing: string | null = null;
  const trailingIdx = line.indexOf(' :', cursor);
  let head: string;
  if (trailingIdx !== -1) {
    head = line.slice(cursor, trailingIdx);
    trailing = line.slice(trailingIdx + 2);
  } else {
    head = line.slice(cursor);
  }

  const tokens = head.split(' ').filter((t) => t.length > 0);
  if (tokens.length === 0) return null;

  const [command, ...params] = tokens;
  return {
    tags,
    prefix,
    command: command!.toUpperCase(),
    params,
    trailing,
  };
}

const TWITCH_IDENT_RE = /^[a-z0-9_]{1,32}$/;
const TWITCH_OAUTH_RE = /^(?:oauth:)?[A-Za-z0-9_-]{1,256}$/;

export function normalizeTwitchChannel(channel: string): string {
  const firstSegment = channel
    .trim()
    .replace(/^#/, '')
    .replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '')
    .split(/[/?#\r\n\s]/)[0] ?? '';
  const lower = firstSegment.toLowerCase();
  return TWITCH_IDENT_RE.test(lower) ? lower : '';
}

function sanitizeTwitchUsername(username: string | undefined): string | undefined {
  if (!username) return undefined;
  if (/[\r\n\s]/.test(username.trim())) return undefined;
  const normalized = username.trim().toLowerCase();
  return TWITCH_IDENT_RE.test(normalized) ? normalized : undefined;
}

function sanitizeTwitchOauthToken(oauthToken: string | undefined): string | undefined {
  if (!oauthToken) return undefined;
  const trimmed = oauthToken.trim();
  if (!trimmed || /[\r\n\s]/.test(trimmed)) return undefined;
  return TWITCH_OAUTH_RE.test(trimmed) ? trimmed : undefined;
}

export function parseTwitchPrivmsg(
  parsed: ParsedIrcMessage,
  fallbackChannel: string
): StreamChatMessage | null {
  if (parsed.command !== 'PRIVMSG' || parsed.trailing === null) return null;

  const channelRaw = parsed.params[0] ?? `#${fallbackChannel}`;
  const channel = normalizeTwitchChannel(channelRaw);

  const prefixNick = parsed.prefix ? parsed.prefix.split('!')[0] ?? '' : '';
  const author = parsed.tags['display-name'] || prefixNick || 'viewer';
  const authorColor =
    parsed.tags.color && /^#[0-9a-fA-F]{6}$/.test(parsed.tags.color)
      ? parsed.tags.color
      : undefined;

  const badgesRaw = parsed.tags.badges ?? '';
  const badges = badgesRaw
    ? badgesRaw
        .split(',')
        .map((entry) => entry.split('/')[0]?.trim() ?? '')
        .filter((badge) => badge.length > 0)
    : [];

  const sentTsRaw = parsed.tags['tmi-sent-ts'];
  const parsedTs = sentTsRaw ? Number.parseInt(sentTsRaw, 10) : Number.NaN;
  const timestampMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();

  const id =
    parsed.tags.id ||
    `tw-${timestampMs}-${author}-${parsed.trailing.slice(0, 12)}`;

  return {
    id,
    source: 'twitch',
    channel,
    author,
    authorColor,
    badges,
    text: parsed.trailing,
    timestampMs,
  };
}

function generateAnonymousNick(): string {
  const bytes = new Uint8Array(2);
  globalThis.crypto.getRandomValues(bytes);
  const num = 10000 + (((bytes[0]! << 8) | bytes[1]!) % 89999);
  return `justinfan${num}`;
}

export interface TwitchIrcCallbacks {
  readonly onMessage: (msg: StreamChatMessage) => void;
  readonly onHealthChange?: (health: RelayHealth) => void;
}

/**
 * Direct browser WebSocket client to Twitch IRC (`wss://irc-ws.chat.twitch.tv:443`).
 * Supports anonymous `justinfan` read-only viewing and optional OAuth write mode.
 */
export class TwitchIrcClient {
  private ws: WebSocket | null = null;
  private channel = '';
  private oauthToken: string | undefined;
  private username: string | undefined;
  private canWrite = false;
  private shouldStayConnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pendingPingAtMs: number | null = null;
  private reconnectAttempt = 0;
  private health: RelayHealth = {
    transportId: 'twitch-irc-overlay',
    url: TWITCH_IRC_WS_URL,
    status: 'disabled',
    rttMs: null,
    lastEventAtMs: null,
  };
  private readonly callbacks: TwitchIrcCallbacks;

  constructor(callbacks: TwitchIrcCallbacks) {
    this.callbacks = callbacks;
  }

  public getHealth(): RelayHealth {
    return this.health;
  }

  public isWriteEnabled(): boolean {
    return this.canWrite && this.ws?.readyState === WebSocket.OPEN;
  }

  public async connect(
    channelInput: string,
    oauthToken?: string,
    username?: string
  ): Promise<void> {
    const normalized = normalizeTwitchChannel(channelInput);
    if (!normalized) {
      throw new Error('Invalid Twitch channel name');
    }

    this.disconnect();
    this.channel = normalized;
    this.oauthToken = sanitizeTwitchOauthToken(oauthToken);
    this.username = sanitizeTwitchUsername(username);
    this.canWrite = Boolean(this.oauthToken && this.username);
    this.shouldStayConnected = true;
    this.reconnectAttempt = 0;

    if (typeof globalThis.WebSocket !== 'function') {
      this.updateHealth({
        status: 'disconnected',
        error: 'WebSocket API unavailable',
      });
      return;
    }

    await this.openSocket();
  }

  public sendChatMessage(text: string): boolean {
    if (/[\r\n]/.test(text)) {
      return false;
    }
    const trimmed = text.trim();
    if (
      !trimmed ||
      !this.canWrite ||
      !this.ws ||
      this.ws.readyState !== WebSocket.OPEN ||
      !TWITCH_IDENT_RE.test(this.channel)
    ) {
      return false;
    }
    const sanitized = trimmed.replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, 500);
    if (!sanitized.trim()) return false;
    return this.sendIrcLine(this.ws, `PRIVMSG #${this.channel} :${sanitized}`);
  }

  private sendIrcLine(ws: WebSocket, line: string): boolean {
    if (/[\r\n]/.test(line)) {
      return false;
    }
    ws.send(line);
    return true;
  }

  public disconnect(): void {
    this.shouldStayConnected = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      try {
        if (this.ws.readyState === WebSocket.OPEN && this.channel) {
          this.sendIrcLine(this.ws, `PART #${this.channel}`);
        }
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.pendingPingAtMs = null;
    this.canWrite = false;
    this.updateHealth({
      status: 'disabled',
      rttMs: null,
      error: undefined,
    });
  }

  private openSocket(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.updateHealth({ status: 'connecting', error: undefined });

      let resolved = false;
      const finish = () => {
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      let ws: WebSocket;
      try {
        ws = new WebSocket(TWITCH_IRC_WS_URL);
      } catch (err) {
        this.updateHealth({
          status: 'disconnected',
          error: err instanceof Error ? err.message : 'Failed to open Twitch IRC socket',
        });
        this.scheduleReconnect();
        finish();
        return;
      }

      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.reconnectAttempt = 0;

        this.sendIrcLine(ws, 'CAP REQ :twitch.tv/tags twitch.tv/commands');
        if (this.oauthToken && this.username) {
          const token = this.oauthToken.startsWith('oauth:')
            ? this.oauthToken
            : `oauth:${this.oauthToken}`;
          this.sendIrcLine(ws, `PASS ${token}`);
          this.sendIrcLine(ws, `NICK ${this.username}`);
        } else {
          this.sendIrcLine(ws, 'PASS SCHMOOPIIE');
          this.sendIrcLine(ws, `NICK ${generateAnonymousNick()}`);
        }
        this.sendIrcLine(ws, `JOIN #${this.channel}`);

        this.updateHealth({
          status: 'connected',
          lastEventAtMs: Date.now(),
          error: undefined,
        });

        this.startHeartbeat();
        finish();
      };

      ws.onmessage = (event: MessageEvent<unknown>) => {
        if (this.ws !== ws) return;
        const payload = typeof event.data === 'string' ? event.data : String(event.data ?? '');
        const lines = payload.split('\r\n');
        for (const line of lines) {
          if (!line) continue;
          this.handleIrcLine(line);
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.updateHealth({
          status: 'degraded',
          error: 'Twitch IRC connection error',
        });
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        if (this.pingTimer !== null) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (this.shouldStayConnected) {
          this.updateHealth({ status: 'disconnected' });
          this.scheduleReconnect();
        }
        finish();
      };
    });
  }

  private handleIrcLine(rawLine: string): void {
    const parsed = parseIrcLine(rawLine);
    if (!parsed) return;

    if (parsed.command === 'PING') {
      const cleanTrailing = (parsed.trailing ?? 'tmi.twitch.tv').replace(/[\r\n]+/g, '');
      const target = ` :${cleanTrailing || 'tmi.twitch.tv'}`;
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.sendIrcLine(this.ws, `PONG${target}`);
      }
      this.updateHealth({ lastEventAtMs: Date.now() });
      return;
    }

    if (parsed.command === 'PONG') {
      const nowMs = Date.now();
      const rttMs =
        this.pendingPingAtMs !== null
          ? Math.max(0, Math.round(nowMs - this.pendingPingAtMs))
          : this.health.rttMs;
      this.pendingPingAtMs = null;
      this.updateHealth({
        status: 'connected',
        rttMs,
        lastEventAtMs: nowMs,
      });
      return;
    }

    if (parsed.command === 'RECONNECT') {
      this.ws?.close();
      return;
    }

    if (parsed.command === 'PRIVMSG') {
      const msg = parseTwitchPrivmsg(parsed, this.channel);
      if (msg) {
        this.updateHealth({ lastEventAtMs: Date.now() });
        this.callbacks.onMessage(msg);
      }
    }
  }

  private startHeartbeat(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
    }
    const sendPing = () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      this.pendingPingAtMs = Date.now();
      this.sendIrcLine(this.ws, 'PING :kadr-rtt');
    };
    sendPing();
    this.pingTimer = setInterval(sendPing, 20_000);
  }

  private scheduleReconnect(): void {
    if (!this.shouldStayConnected || this.reconnectTimer !== null) return;
    const delayMs = Math.min(15_000, 1_000 * 2 ** this.reconnectAttempt);
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldStayConnected) {
        void this.openSocket();
      }
    }, delayMs);
  }

  private updateHealth(patch: Partial<RelayHealth>): void {
    this.health = { ...this.health, ...patch };
    this.callbacks.onHealthChange?.(this.health);
  }
}
