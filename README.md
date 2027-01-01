# Kadr

Multiplatform synchronized co-watching and live-stream watch-party app built for **Web (PWA)**, **Telegram Mini Apps (TMA)**, and desktop wrappers (**Tauri**).

## Key Features

- **Host-Authoritative Playback Sync:** Cristian clock synchronization, PLL drift correction, Web Worker timer, and deterministic host failover with replicated room state.
- **Zero Server Media Proxy:** Media plays directly from source providers or via peer-to-peer WebRTC streams (local files / tab sharing).
- **Video Providers:** YouTube, Twitch, VK Video, Rutube, Vimeo, OK.ru, direct HLS/MP4/WebM streams (with subtitles), and local file playback.
- **Hybrid & Serverless Transport Bus:** WebRTC DataChannels (mesh/star), end-to-end encrypted Nostr relays, optional Matrix chat adapter, WebTorrent WSS discovery trackers, Twitch IRC overlay, and an optional stateless micro-WebSocket signaling server.
- **Voice Chat:** WebRTC voice engine with VAD, push-to-talk, per-peer mixer, and automatic video audio ducking.
- **Theming & Localization:** OKLCH-calibrated accent presets and custom accent picker, Cinema dark/light themes, Telegram theme sync, and built-in UI localization (`en`, `ru`) with runtime language switching and `Intl.PluralRules` support.

## Project Structure

```text
src/
  app/         # App shell, router, preferences store, stage media hooks
  i18n/        # Localization engine and language packs (en, ru)
  platform/    # Platform adapters (Web PWA, Telegram Mini App, Tauri) & deep links
  providers/   # Media provider adapters and provider registry
  sync/        # Clock worker, Cristian offset, PLL sync, room state machine & failover
  theme/       # OKLCH palette generator, theme tokens, ThemeProvider
  transport/   # E2EE crypto, WebRTC, Nostr, Matrix, tracker, WS signaling, Twitch IRC
  ui/          # Launch console, room workspace, video stage, panels & modals
  voice/       # Voice engine, VAD, PTT, mixer, auto-ducker
server/        # Optional stateless micro-WebSocket signaling server & Telegram auth
tests/         # Vitest test suite
```

## Getting Started

### Prerequisites

- Node.js 20+
- npm

### Install Dependencies

```bash
npm install
```

### Development

Start the Vite frontend dev server (`http://localhost:5173`):

```bash
npm run dev
```

Start the optional stateless micro-WebSocket signaling server (`ws://localhost:8787/ws`, health check at `/health`):

```bash
npm run dev:server
```

Optional signaling server environment variables:

- `PORT` — server port (default: `8787`)
- `HOST` — bind address (default: `0.0.0.0`)
- `TELEGRAM_BOT_TOKEN` — enables HMAC-SHA256 verification of Telegram Mini App `initData`

### Build & Test

```bash
npm run typecheck
npm test
npm run build
```

## Adding a Video Provider

1. Create a new provider module in `src/providers/<provider-id>/index.ts` implementing the provider interface in `src/providers/types.ts`.
2. Register it in `src/providers/registry.ts` and `src/config.ts`.

## Localization

Application UI strings live in `src/i18n/` (`en.ts`, `ru.ts`) and are switched at runtime without reloading the page.
