import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocketServer, type RawData } from 'ws';
import { createSignalingCore } from './signaling-core';
import type { SignalingServerConfig } from './types';

const DEFAULT_CONFIG: SignalingServerConfig = {
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? '0.0.0.0',
  wsPath: '/ws',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
  maxPeersPerRoom: 64,
  maxPayloadBytes: 64 * 1024,
  heartbeatIntervalMs: 30_000,
};

function rawDataToBuffer(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.from(raw);
}

/**
 * Stateless (<30 MB RAM, zero DB) micro-WebSocket signaling server delegating
 * all room/topic routing, Telegram initData HMAC-SHA256 verification, payload
 * validation, superseded-socket safety, and idle peer pruning to `createSignalingCore`.
 */
export function createSignalingServer(
  partialConfig: Partial<SignalingServerConfig> = {}
) {
  const config: SignalingServerConfig = { ...DEFAULT_CONFIG, ...partialConfig };
  const core = createSignalingCore({
    maxPeersPerRoom: config.maxPeersPerRoom,
    maxPayloadBytes: config.maxPayloadBytes,
    telegramBotToken: config.telegramBotToken,
  });

  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      const stats = core.getStats();
      const payload = JSON.stringify({
        ok: true,
        rooms: stats.roomCount,
        peers: stats.peerCount,
        verifiedPeers: stats.verifiedPeerCount,
        memoryRssBytes: stats.memoryRssBytes,
        uptimeSeconds: Math.round(process.uptime()),
      });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(payload);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  const wss = new WebSocketServer({
    server,
    path: config.wsPath,
    maxPayload: config.maxPayloadBytes,
  });

  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      core.handleMessage(socket, rawDataToBuffer(raw));
    });

    socket.on('close', () => {
      core.handleDisconnect(socket);
    });

    socket.on('error', () => {
      core.handleDisconnect(socket);
    });
  });

  let pruneTimer: ReturnType<typeof setInterval> | null = null;
  const idleTimeoutMs = Math.max(config.heartbeatIntervalMs * 3, 90_000);

  const start = (): Promise<{ readonly port: number; readonly host: string }> =>
    new Promise((resolve) => {
      if (pruneTimer === null && config.heartbeatIntervalMs > 0) {
        pruneTimer = setInterval(() => {
          core.pruneIdlePeers(idleTimeoutMs);
        }, config.heartbeatIntervalMs);
        pruneTimer.unref?.();
      }
      server.listen(config.port, config.host, () => {
        const address = server.address();
        const boundPort =
          typeof address === 'object' && address ? address.port : config.port;
        resolve({ port: boundPort, host: config.host });
      });
    });

  const stop = (): Promise<void> =>
    new Promise((resolve, reject) => {
      if (pruneTimer !== null) {
        clearInterval(pruneTimer);
        pruneTimer = null;
      }
      core.clear();
      wss.close(() => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    });

  return { server, wss, core, start, stop };
}

export const startSignalingServer = async (
  partialConfig: Partial<SignalingServerConfig> = {}
) => {
  const instance = createSignalingServer(partialConfig);
  const address = await instance.start();
  return { ...instance, ...address };
};

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  const instance = createSignalingServer();
  void instance.start().then(({ host, port }) => {
    console.log(`[kadr-signaling] listening on ws://${host}:${port}/ws`);
  });
}
