# Master Engineering & Design Prompt: Multiplatform Co-Watching App (Web + Telegram Mini App)

> **Usage:** Copy everything below `[QUICK CONFIG]` into your AI coding agent or engineering workspace. Edit the configuration block to customize branding, starter providers, or default relays before execution.

---

## `[QUICK CONFIG]`

```yaml
PRODUCT_NAME: "Kadr"                          # Replace with your app name
APP_LOCALES: ["en", "ru"]                     # Native bilingual UI (zero-reload switch)
DEFAULT_LOCALE: "auto"                        # Auto-detect from Telegram WebApp or browser
ACCENT_PRESETS: ["crimson", "cobalt", "cyan", "amber", "emerald", "plum", "custom"]
DEFAULT_ACCENT: "crimson"                     # User-customizable in Settings (OKLCH calibrated)
SIGNALING_MODE: "hybrid"                      # hybrid (Stateless Micro-WS + Serverless Nostr/Tracker fallback)
NEUTRAL_TRANSPORTS: ["webrtc-dc", "nostr-e2ee", "matrix-optional", "twitch-irc-overlay"]
STARTER_PROVIDERS: ["youtube", "twitch", "vkvideo", "rutube", "direct-media", "local-file", "vimeo", "okru"]
```

---

## `[ROLE & SYSTEM INVARIANT]`

Act as a **Principal Distributed Systems Architect**, **Staff WebRTC/Media Engineer**, and **Design Director** (caliber of Apple TV, Linear, Telegram, and Teenage Engineering). Design and build a multiplatform synchronized co-watching and live-stream party application with real-time text chat, voice chat, reactions, and shared queues (comparable in domain to Rave / Watch2Gether / Hyperbeam) engineered to run seamlessly across **Telegram Mini Apps (TMA)**, **Desktop & Mobile Web (PWA)**, and **Desktop/Mobile Wrappers (Tauri v2 / Capacitor)**.

### Core Architectural Invariant: Host-Authoritative & Near-Zero Server Load
1. **Zero Server Media Proxy:** Our backend must **never** proxy, transcode, buffer, or store media streams. Clients pull streams directly from source embeds/CDNs (YouTube, Twitch, VK Video, Rutube, HLS/DASH), or receive direct P2P WebRTC media streams from the **Room Host** when playing a local file or sharing a browser tab.
2. **Host-Centric Execution:** The Room Host's client bears the primary coordination workload: running the authoritative room state machine (playback clock, queue, permissions, moderation, sync heartbeats, and Star/Tree packet fan-out for rooms with 7+ viewers).
3. **Serverless Fault Tolerance (Deterministic Host Failover):** Room state (playback reference, queue, governance rules, participant list, and recent chat buffer) is replicated across peers as Lamport-versioned snapshots (or Yjs CRDT) cached in memory and `IndexedDB`. If the Host's Telegram WebView closes or network drops, the longest-connected Co-Host/Peer deterministically assumes Host authority without interrupting playback.
4. **P2P + Neutral Third-Party Services for Chat & Signaling:** Primary chat, reactions, and sync packets traverse direct `WebRTC DataChannels`. To handle restrictive firewalls/NATs without expensive managed TURN infrastructure, preserve room chat across reconnects, and allow **100% serverless operation**, build a pluggable **Neutral Transport Bus**:
   - **Public Nostr Relays (End-to-End Encrypted)** for both serverless WebRTC SDP/ICE signaling and fallback/persistent text chat.
   - **Optional Matrix Protocol Adapter** for federated persistent E2EE chat rooms (public or user-supplied homeserver).
   - **Serverless WebRTC Discovery Trackers** (WebTorrent WSS trackers / public MQTT over WSS) as a backup zero-backend signaling layer.
   - **Client-Side Stream Chat Overlay** (direct WebSocket to Twitch IRC alongside private room chat).
   - **Optional Stateless Micro-Signaling Node (<30 MB RAM, zero DB):** Only for `<50 ms` WebRTC SDP handshakes and cryptographic `Telegram.WebApp.initData` verification; disabling it must degrade cleanly into pure serverless mode.

---

## `[STRICT ANTI-SLOP CONSTRAINTS]` — Visual, Color, Linguistic & Engineering Discipline

Enforce these rules unconditionally across every UI screen, copy string, and code module:

### 1. Visual & Color Discipline (No AI-Slop Neon Purple, Zero Arbitrary Hue Bans)
- **EXPLICITLY FORBIDDEN (The "AI-Slop" Visual Cliché):**
  - Generic neon-purple / indigo-to-purple-to-pink SaaS gradients (`from-indigo-500 via-purple-500 to-pink-500`), glowing purple/magenta ambient blur orbs floating behind cards, fuzzy neon `box-shadow` halos, low-contrast frosted glass layered indiscriminately over video frames, bloated triple-nested cards (`p-8 rounded-3xl`) that starve the video viewport, emoji clutter in headings/buttons/toasts (`🚀`, `✨`, `🔥`, `🎉`), decorative icons slapped onto every line of text, and fake "3-bar connection" graphics disconnected from real telemetry.
- **EXPLICITLY REQUIRED (Full Color Freedom with Architectural Taste):**
  - **Do NOT artificially avoid or ban hues (cyan, blue, red, emerald, amber, coral, violet, white, etc.) out of superstition.** Every part of the color spectrum is welcome when applied with intentional hierarchy, controlled saturation, and crisp readability.
  - **Design Aesthetic — "Tactile Cinema & Broadcast Studio":** The video frame is the visual centerpiece and gets maximum viewport real estate. Surround it with clean, color-neutral theater surfaces (deep obsidian `#0A0A0C` canvas, `#121216` panel surface, `#1B1B21` elevated controls, crisp `1px solid rgba(255,255,255,0.08)` hairlines) — plus an optional clean Light/Daylight theme and Telegram Theme Sync — so the movie's own color grading is never muddied.
  - **OKLCH Adaptive Accent System:** Give users a curated multi-hue accent switcher (e.g., Cinema Crimson, Cobalt Blue, Signal Cyan, Warm Amber, Studio Emerald, Rich Plum, plus a full custom hex/OKLCH picker). Compute hover, active, subtle-tint, and foreground contrast states parametrically in `OKLCH` so every hue maintains WCAG AA+ legibility.
  - **Authentic Media & Presence Color Cues:** Let provider identities (YouTube red, Twitch violet, VK blue, Rutube teal/cobalt) and participant avatar/voice rings bring crisp, restrained life to the interface via `2px` source bars, clean badges, and live voice-activity rings.
  - **Optional Cinema Ambient Edge:** For direct/local/WebRTC streams, support a toggleable 60 fps downsampled canvas ambient edge glow (`8%–14%` opacity) sampling the *actual* live colors of the video frame (auto-disabled in Battery/Data Saver mode).
  - **Typography & Micro-Motion:** Clean grotesque sans (`Inter` / `Geist Sans` with complete Cyrillic glyph metrics) paired with **tabular monospace** (`JetBrains Mono` / `Geist Mono`, `font-variant-numeric: tabular-nums`) for every timecode (`01:14:22`), ping (`18 ms`), drift (`+14 ms`), and bitrate readout so digits never jitter horizontally. Motion curves are fast and tactile (`140ms–180ms cubic-bezier(0.2, 0, 0, 1)`), never sluggish rubbery springs.

### 2. Linguistic Anti-Slop (Idiomatic Bilingual UI: English & Russian)
- **FORBIDDEN in English:** Hollow SaaS marketing fluff (*"Seamless co-watching experience"*, *"Unleash"*, *"Dive in!"*, *"Awesome!"*, *"Elevate your watch party"*, *"Operation completed successfully"*).
- **FORBIDDEN in Russian:** Stiff machine translations and bureaucratic calques (*"Добро пожаловать в инновационное пространство совместного просмотра!"*, *"Наслаждайтесь бесшовным опытом"*, *"Исследуйте функции"*, *"Успешно выполнено!"*).
- **REQUIRED:** Tight, natural, human-written microcopy in **both `en` and `ru`** (zero hardcoded strings in components, live runtime switching without page reload, auto-detection from `Telegram.WebApp` / `navigator.language`, and proper Russian plural morphology via `Intl.PluralRules` — e.g., *1 зритель / 2 зрителя / 5 зрителей*):
  - `en` / `ru` calibration pairs:
    - *"In sync"* / *"Синхронно"*
    - *"Snap to host"* / *"Догнать хоста"*
    - *"Queue is empty — paste a link"* / *"В очереди пусто — вставьте ссылку"*
    - *"Duck video when speaking"* / *"Приглушать видео при голосе"*
    - *"Bluetooth audio offset"* / *"Задержка Bluetooth-наушников"*
    - *"Wait on buffering peers"* / *"Ожидать при буферизации"*
    - *"Native player controls"* / *"Контролы плеера"*
- Every UI container, tab, and button must gracefully fit longer Russian strings without overflow, awkward wrapping, or clipped badges.

### 3. Engineering Anti-Slop
- Zero `// TODO` stubs, zero fake `Math.random()` ping indicators, and zero non-functional settings controls. Every toggle and slider must wire directly into real player adapters, `AudioContext`, `RTCPeerConnection`, or room state. Where an external cross-origin iframe blocks programmatic quality control, honestly expose `Native Controls Passthrough` instead of a broken dropdown.

---

## `[PLATFORM ADAPTERS]` — Telegram Mini App, Web PWA & Multiplatform Nuances

Isolate all platform-specific behavior behind a strict `PlatformBridge` interface (`TelegramBridge`, `WebPWABridge`, `DesktopTauriBridge`):

### 1. Telegram Mini App (TMA SDK v8+)
- **Cross-Platform Deep-Link Parity & `startapp` Byte/Charset Safety:**
  - Telegram's `start_param` (`https://t.me/<bot>/<app>?startapp=<payload>`) strictly accepts only **`[A-Za-z0-9_-]`** up to **512 bytes** (no `#`, `+`, `/`, or `=`).
  - Encode room invite parameters identically across platforms using unpadded Base64URL:
    - Web URL: `https://<domain>/r/<roomId>#k=<secretB64Url>`
    - Telegram TMA URL: `https://t.me/<bot>/<app>?startapp=r_<roomId>__k_<secretB64Url>`
  - A friend in Telegram iOS Mini App and a friend on Desktop Firefox join the exact same encrypted room in one click with zero sign-up.
- **Identity & Optional Cryptographic Verification:** Read display name, `@username`, `photo_url`, and `language_code` directly from `Telegram.WebApp.initDataUnsafe.user`. When the optional micro-signaling worker is configured, verify `initData` via HMAC-SHA256 to prevent spoofing.
- **Swipe, Viewport, Fullscreen & Safe-Area Mastery:**
  - Call `WebApp.expand()`, `WebApp.disableVerticalSwipes()` (critical so scrolling chat/queue or scrubbing the seek bar never swipe-dismisses the Mini App!), `WebApp.setHeaderColor()`, and `WebApp.setBackgroundColor()` on mount to eliminate white flash.
  - Support `WebApp.requestFullscreen()` and `WebApp.lockOrientation()` for landscape theater viewing.
  - Bind layout geometry to `--tg-viewport-stable-height`, `--tg-safe-area-inset-*`, and `--tg-content-safe-area-inset-*` so Telegram's native top capsule/close buttons never overlap player telemetry or controls.
  - Handle Telegram v8+ `activated` / `deactivated` lifecycle events (when a user minimizes the Mini App to Telegram's bottom bar) without tearing down active voice/sync connections.
- **iOS WKWebView & Android WebView Single-Gesture Audio/Autoplay Unlocker:**
  - Mobile WebViews block unmuted cross-origin iframe playback and `AudioContext` startup until a synchronous user gesture. Always enforce `playsinline` / `webkit-playsinline` (`playsinline=1` for embeds) so iOS never hijacks the video into the native fullscreen player.
  - When joining a live room, overlay a compact tactile prompt over the video (*"Join Live · Enable Audio"* / *"Войти в эфир · Включить звук"*) whose single `pointerup`/`click` handler synchronously: (1) resumes WebRTC voice `AudioContext`, (2) unmutes and calls `.play()` on the active media provider, and (3) locks sync to the Host's clock.
- **Native Telegram Touchpoints:** Map Telegram's `BackButton` to leave room / close drawers, trigger `HapticFeedback` (`impactOccurred` / `selectionChanged`) on PTT press, resync, and reactions, and invite friends via `openTelegramLink` share sheet / `switchInlineQuery` without navigating away from the Mini App.

### 2. Web (Desktop & Mobile PWA)
- **Background Tab Throttling Defense:** Browsers throttle `setInterval` to 1 Hz in hidden tabs, which breaks Host sync heartbeats if the Host alt-tabs. Run Host clock heartbeats and Cristian sync timers inside a **dedicated Web Worker** so sync precision stays locked even when minimized.
- **WakeLock, MediaSession & Picture-in-Picture:** Acquire `navigator.wakeLock.request('screen')` during active playback (re-acquiring on `visibilitychange`), integrate `navigator.mediaSession` for OS lock-screen/hardware media controls (respecting room permissions), and support native Picture-in-Picture (`requestPictureInPicture` / `documentPictureInPicture` when available) for direct/local streams.
- **Virtual Keyboard Protection:** Listen to `window.visualViewport` resize events on mobile Web and TMA. Opening the keyboard to type in chat must **never** push the top pinned `16:9` video off-screen; only the scrollable chat area shrinks above the sticky input bar.
- **Frictionless Local Identity:** Generate a persistent `Ed25519` peer keypair stored in `IndexedDB` (retaining Host/Co-Host privileges across reloads) with editable nickname, avatar color/initials, and optional Telegram Login Widget binding.

### 3. Desktop & Mobile Native Wrappers (`Tauri v2` & `Capacitor` Ready)
- Because storage, deep links, screen capture, and window chrome route through `PlatformBridge`, wrapping the app in Tauri v2 unlocks system-audio window capture, always-on-top mini-player mode, global OS Push-to-Talk hotkeys (even while gaming), and optional `X-Frame-Options` bypass without modifying core modules.

---

## `[NETWORK, SYNC & NEUTRAL TRANSPORTS]` — P2P Topology, Neutral Chat & Native Telemetry

### 1. Client-Side E2EE Key Derivation (Zero Server Secrets)
Derive two separate deterministic values from `roomSecret` using Web Crypto (`HKDF-SHA256`):
1. `publicTopicId` — an opaque hash used to discover peers on public neutral relays without revealing room name or secret.
2. `roomCipherKey` (`AES-256-GCM`) — encrypts every signaling payload, chat message, queue item, and state snapshot traversing neutral public relays. Relay operators see only authenticated ciphertext.

### 2. Multi-Layer Transport & Neutral Chat Bus (`TransportAdapter`)
Run transports concurrently with seamless automatic failover and user visibility:
1. **WebRTC DataChannels (`webrtc-dc` — Primary):**
   - Two channels per peer connection: `reliable-ordered` (chat, queue mutations, state snapshots, subtitle files) and `unreliable-unordered` (`maxRetransmits: 0`, clock sync pings, live reactions, voice activity pulses).
   - Adaptive topology: **Full Mesh** for ≤6 peers (minimum peer-to-peer latency); automatic transition to **Host-Routed Star** (with optional high-upload Sub-Host fan-out nodes) for 7+ peers.
2. **Public Nostr Relays (`nostr-e2ee` — Neutral Chat & Serverless Signaling):**
   - Connects over WebSocket to a configurable pool of public Nostr relays (auto-benchmarking RTT and using the fastest 2–3 relays simultaneously for redundancy).
   - Dual role: (a) 100% serverless WebRTC SDP/ICE handshake; (b) `AES-256-GCM` encrypted text chat and room state heartbeat channel so rooms keep working seamlessly behind strict corporate/mobile NATs that block UDP/WebRTC, while providing recent room chat scrollback on reconnect.
3. **Matrix Protocol Bridge (`matrix-optional` — Federated Persistent Chat):**
   - Pluggable adapter connecting a watch party to a guest or user-authenticated Matrix room on any public or self-hosted Matrix homeserver via the standard Client-Server REST/Sync API for communities wanting durable chat history.
4. **Serverless WebRTC Discovery Fallback (`tracker-wss`):**
   - Optional lightweight WebTorrent WSS tracker / public MQTT-over-WSS signaling adapter ensuring zero single-point-of-failure dependency on any single neutral network.
5. **External Live Stream Chat Overlay (`stream-chat`):**
   - When watching a Twitch stream, surface a tabbed *"Stream Chat"* panel connecting directly from the browser to `wss://irc-ws.chat.twitch.tv:443` (anonymous `justinfan` read-only or user OAuth) right next to the private party chat.
6. **Bring-Your-Own Network Config:** In Advanced Network Settings, power users can add/edit custom Nostr relay URLs, Matrix homeservers, or custom STUN/TURN ICE server credentials (`urls`, `username`, `credential`).

### 3. PLL Adaptive Sync Engine & Anti-Spoiler Live Sync
- **Clock Offset Estimation:** Every 3 seconds (driven from a Web Worker), peers exchange `(t1, t2, t3, t4)` Cristian clock probes with the Host, applying a 5-sample sliding median filter to reject jitter spikes and compute exact `clockOffset` and `RTT`.
- **Three-Tier Smooth Drift Correction (User-Tunable Presets):**
  1. **Deadzone (`|Δt| < 120 ms`):** Locked in sync; no intervention.
  2. **PLL Smooth Rate Nudge (`120 ms ≤ |Δt| < 1500 ms`):** Smoothly adjust `playbackRate` (`1.04x–1.08x` when behind, `0.93x–0.96x` when ahead) until `|Δt| < 35 ms`, then restore Host base speed—avoiding jarring audio cuts and buffer flushes.
  3. **Guarded Hard Seek (`|Δt| ≥ 1500 ms`):** `seekTo(targetPosition + RTT/2 + localAudioOffset)` guarded by an exponential cooldown to prevent seek-buffer thrashing on slow links.
- **Anti-Spoiler Live Stream Latency Alignment:** For live streams (Twitch, YouTube Live, VK Live) exposing broadcaster delay or DVR seek, compare live edge latency across peers and offer *"Align Live Delay to Slowest Peer"* so friends talking over voice chat never spoil a live goal or esports play 5 seconds early.

### 4. Native Connection Quality & Real-Time Telemetry (`ConnectionInspector`)
- Query real browser/WebRTC/player APIs (`RTCPeerConnection.getStats()`, `HTMLVideoElement.getVideoPlaybackQuality()`, `Twitch.Player.getPlaybackStats()`, `navigator.connection`)—never fake icons:
  - **Per-Peer & Self Metrics:** `RTT (ms)`, `Jitter (ms)`, `Packet Loss (%)`, `Send/Recv Bitrate (kbps)`, signed **Sync Drift `Δt` (`+14 ms` / `-88 ms`)**, active **Connection Route** (`LAN / host`, `Direct P2P / srflx`, `TURN Relay`, `Neutral Relay Fallback`), **Video Buffer Ahead (s)**, active **Resolution/FPS**, and **Dropped Frames**.
- Display a minimal, non-distracting status pill in the player bar (`● +14 ms · P2P`); clicking it opens a clean per-peer telemetry drawer with one-click *"Force Re-sync"* and *"Switch to Relay Fallback"*.

---

## `[EXTENSIBLE MEDIA PROVIDER REGISTRY]` — Modular Plug-and-Play Services

Adding, replacing, disabling, or reordering any media service must require **adding or removing a single self-contained folder** (`src/providers/<id>/`) and one declarative entry in `src/providers/registry.ts` (plus optional JSON feature-flag overrides)—with **zero edits to the sync engine, network stack, or UI components**.

### Unified `MediaProviderPlugin` Contract
Each provider folder exports:
- `id`, `name`, `brandColor`, `domains[]`, `icon` (crisp monochrome SVG), `enabledByDefault`.
- `match(input: string): ParsedMediaRef | null` — recognizes full URLs, short links, live URLs, Shorts/Clips, start timecodes (`?t=1m20s`), playlists, and pasted `<iframe>` embed snippets.
- `capabilities: ProviderCapabilities` — honest capability flags: `isLive`, `canSeek`, `canSetPlaybackRate`, `canSelectQualityProgrammatically`, `requiresNativeControlsForQuality`, `supportsAudioDuckingGainNode`, `supportsAmbientCanvas`, `supportsSubtitles`, `supportsStreamChat`.
- Lifecycle API: `mount(container, mediaRef, env)`, `play()`, `pause()`, `seek(seconds)`, `setPlaybackRate(rate)`, `setVolume(0..1)`, `setMuted(bool)`, `getQualityLevels()`, `setQuality(id)`, `getTelemetry()`, `getState()`, `onEvent(cb)`, `destroy()`.

### Required Starter Providers
1. **YouTube (`youtube.com`, `youtu.be`, Shorts `9:16`, Live, Playlists):**
   - Official IFrame Player API (`playsinline: 1`, `origin`). Cleanly handles `error 101 / 150` (embed disabled by uploader) by offering the Host a 1-click fallback to Tab Capture or pasting an alternate link.
2. **Twitch (`twitch.tv/<channel>`, `twitch.tv/videos/<id>`, Clips):**
   - Twitch Interactive Embed v1 SDK with automatic runtime `parent: [window.location.hostname]`. Streams real `getPlaybackStats()` (`hlsLatencyBroadcaster`, `bufferSize`, `codecs`, `skippedFrames`) into `ConnectionInspector`, supports native programmatic `getQualities()` / `setQuality()`, and enables the Twitch IRC Stream Chat tab.
3. **VK Video (`vkvideo.ru`, `vk.com/video...`, `vk.com/clip...`, `video_ext.php`):**
   - Parses `video<oid>_<id>` (including negative community `oid`s and optional `hash` parameters for unlisted/restricted videos), embeds `vk.com/video_ext.php?oid=...&id=...&hd=2&js_api=1`, and controls playback via `VK.VideoPlayer` (`play`, `pause`, `seek`, `setVolume`, `getCurrentTime`, listening to `started`, `resumed`, `paused`, `timeupdate`, `error`).
4. **Rutube (`rutube.ru/video/<id>`, `rutube.ru/shorts/<id>`, `rutube.ru/play/embed/<id>`):**
   - Embeds `https://rutube.ru/play/embed/<id>` and implements the bidirectional `window.postMessage` protocol (`player:play`, `player:pause`, `player:setCurrentTime`, `player:setVolume`, `player:mute`, listening for `player:currentTime`, `player:changeState`, `player:durationChange`).
5. **Direct Stream (`HLS .m3u8`, `DASH .mpd`, `.mp4`, `.webm`, `.mkv` direct URLs):**
   - Native `<video>` + `hls.js` with full in-app resolution/bitrate selector (`Auto`, `360p`..`4K`), audio track picker, shared `.vtt`/`.srt` subtitle drag-and-drop synced to all peers (with customizable font size/position/time-offset), Web Audio API dialogue normalizer, PiP, and optional `Ambient Canvas` edge glow.
6. **Local File & Tab Share (`local-file` — Dual Mode):**
   - **Mode A — Zero-Upload Hash-Match (Best for 4K/HDR Movies):** Everyone picks the same local file on their device; a fast ~50 ms partial SHA-256 fingerprint (first/middle/last 2 MB + byte length) verifies exact match and syncs native local playback at zero upload cost.
   - **Mode B — Host P2P WebRTC Stream:** When only the Host owns the file (or shares a desktop browser tab via `getDisplayMedia` for unsupported sites), stream directly over WebRTC (`captureStream()`) with real-time Host controls for output resolution, FPS (`30`/`60`), and max bitrate (`1.5–12 Mbps`) via `RTCRtpSender.setParameters`.
7. **Easy-Swap Reference Plugins (`Vimeo` & `OK.ru Video`):**
   - Clean, well-documented ~100-line single-folder adapters serving as copy-paste templates so any developer can add Dailymotion, SoundCloud, PeerTube, Kinescope, or custom internal players in 15 minutes.

### Smart Hybrid Control Passthrough (Solving Cross-Origin Iframe Limits)
For iframe providers where captions or `1080p/4K` gear selection live inside the cross-origin player (YouTube, VK, Rutube), include a 1-click **"Player Controls / Custom HUD"** toggle: clicking it passes `pointer-events` straight to the native embed while the adapter continues intercepting player state events and syncing authorized actions to the room.

---

## `[OPTIONS, VOICE & ROOM CONTROLS]` — Rich Native Controls Matrix

Clearly separate **"My Device"** (local-only preferences) from **"Room Rules"** (Host / Co-Host controls):

### 1. WebRTC Opus Voice Chat & Smart Auto-Ducking
- Opt-in voice channel (join muted by default): choose **VAD (Voice Activity Detection with live visual dB noise-gate slider)** or **Push-to-Talk** (custom desktop keybind + ergonomic thumb hold button on mobile/TMA).
- Native audio processing toggles (`echoCancellation`, `noiseSuppression`, `autoGainControl`) + Opus DTX/FEC low-bandwidth voice mode.
- **Per-Participant Mixer:** Independent `0%–200%` gain slider and local mute for every person in the room.
- **Smart Auto-Ducking:** When anyone speaks, smoothly duck video volume to a configurable floor (default `35%`, `100 ms` attack, `450 ms` release after speech stops) via Web Audio `GainNode` for direct media and adapter `setVolume()` for iframe embeds.

### 2. Local Playback, Audio & Connection Options
- **Bluetooth / Wireless Audio Offset (`-1000 ms … +2000 ms`):** `25 ms`-increment slider shifting local playback sync target to eliminate Bluetooth headphone lip-sync delay.
- **Quality, Aspect & Bandwidth:** Local resolution cap (`Auto`, `Data Saver 360p/480p`, `Max`), automatic cellular saver via `navigator.connection` (`saveData` / `effectiveType`), **Audio-Only / Radio Mode** for music & podcast streams, and **Aspect Ratio Fitting** (`Fit`, `Fill / Crop 21:9`, `Vertical 9:16 Stage` for Shorts/Clips without wasted black voids).
- **Personal Sync Profile:** 1-tap *"Snap to Host"*, selectable drift strictness (*Strict ±100 ms* for sports/music vs *Balanced ±150 ms* vs *Relaxed ±400 ms* for jittery mobile connections).
- **Visual Comfort & Chat Preferences:** Fullscreen floating chat overlay toggle (opacity + position), spoiler-blur text tag (`||spoiler||`), compact vs comfortable message density, and 1-switch mute for floating reactions.

### 3. Room Governance, Queue & Fallback Modes
- **Three Governance Presets (+ granular toggles):**
  1. *Cinema (Host & Co-Hosts Only)* — locked playback and queue management.
  2. *DJ Queue (Democratic)* — anyone adds links to queue; auto-play next + *Vote to Skip* threshold (e.g. `>50%`).
  3. *Open Party* — anyone can pause/seek, **always attributed via crisp inline event toast** (*"Alex paused at 42:18 · Resume"*) so no one disrupts playback anonymously.
- **Wait on Buffering Peers:** Optional small-group setting (2–6 viewers) that softly pauses playback when someone stalls >2 s (*"Waiting for Anna's buffer… · Skip wait"*).
- **Smart Queue & Watch History:** Client-side title/thumbnail/duration lookup (oEmbed for YouTube/Vimeo/Rutube + clean URL fallback on CORS), drag-and-drop reorder, per-item start timecode, quick *"Play Next"* / *"Add to Queue"*, and exportable session watch history.
- **Synchronized 3-2-1 Countdown Mode:** Manual precision room timer + voice/chat sync for external DRM platforms (Netflix, Apple TV+, Kinopoisk) played in parallel windows.
- **Moderation & Privacy:** Room lock, knock-to-join approval queue, slow-mode chat, reaction cooldown, Co-Host promotion, and kick/ban by persistent `Ed25519` peer ID or Telegram user ID.

---

## `[RESPONSIVE CINEMA LAYOUTS & UX FLOW]`

### 1. Three Purpose-Built Responsive Postures
1. **Desktop & Tablet Landscape (Asymmetric Theater Split):**
   - Left Stage (`flex-1`, `76%–82%` width): Edge-clean video stage with auto-hiding top/bottom HUD (`2.2 s` cursor idle fade).
   - Right Dock (`340px`, user-resizable, instantly collapsible into **100% Zen Mode** via `T` shortcut): Crisp segmented tabs (`Chat` | `Queue (N)` | `Voice & People (N)` | `Net & Options`), plus a slim pinned bottom voice/mic bar.
   - In **Zen Mode**, optional minimal chat lines float briefly over the bottom-left safe area with clean text shadow (no heavy card boxes) and fade out after 5 s.
2. **Mobile Portrait & Telegram Mini App (Pinned Top Stage):**
   - Top edge-to-edge `16:9` pinned player (honoring `--tg-content-safe-area-inset-top`, adapting cleanly to `9:16` vertical clips with an expandable compact height cap so chat remains usable).
   - Immediately underneath: `34px` tactile telemetry & action strip (active speaker avatars with live voice rings, provider micro-badge, sync pill `● +14 ms`, quick paste-link button, and mic/PTT toggle).
   - Bottom Deck: Tabbed `Chat` | `Queue` | `People` | `Options` with `visualViewport`-aware sticky composer and a compact 5-reaction trigger bar.
3. **Mobile Landscape (Immersive Fullscreen):**
   - `100vw × 100dvh` video canvas, thumb-accessible edge PTT hold button, tap-to-toggle clean HUD, and an optional `280px` translucent right-hand chat drawer that never pauses playback.

### 2. Zero-Marketing Instant Launch Screen
- Do **not** build a bloated SaaS marketing landing page. The root view is an **immediate room launcher**: unified link/file input (*"Paste YouTube, Twitch, VK Video, Rutube, or .m3u8 link — or drop a local file"*), quick governance selector, *"Open Room"* primary action, language toggle (`EN` / `RU`), accent swatch selector, and recent rooms loaded from `IndexedDB`. Opening an invite link skips the launcher completely straight into the live room.

---

## `[TECH STACK & MODULAR BLUEPRINT]`

- **Frontend Core:** TypeScript (`strict: true`), Vite, React 19 (or SolidJS — pick one stack and maintain strict consistency), Zustand for UI/settings state, deterministic replicated room state (Lamport-clocked reducer or Yjs) persisted in `IndexedDB`.
- **Styling:** Tailwind CSS v4 (or CSS Modules) driven strictly by **OKLCH semantic design tokens** (zero uncustomized stock theme defaults).
- **Networking & Media:** Native `RTCPeerConnection` + `Web Audio API` (VAD, GainNode auto-ducking, dialogue normalizer), `hls.js`, Web Worker timer loop, `@telegram-apps/sdk` (with safe browser fallback mock), lightweight Nostr WebSocket client + Web Crypto `AES-256-GCM` / `HKDF-SHA256`.
- **Optional Stateless Micro-Signaling Worker (`server/`):** `<250`-line Node/Bun/Cloudflare Worker strictly for fast SDP exchange and optional `Telegram.WebApp.initData` HMAC verification (`<30 MB` RAM, zero database). The client must remain fully functional in pure serverless mode when `server/` is turned off.

```text
src/
  app/                  # Entry, room router (/r/:id & TMA start_param decoder), providers
  platform/             # PlatformBridge: telegram.ts, web-pwa.ts, tauri.ts
  sync/                 # Web Worker clock, Host state machine, Cristian RTT, PLL engine, Host failover
  transport/            # TransportAdapter: webrtc-mesh-star.ts, nostr-e2ee.ts, matrix.ts, tracker-wss.ts, twitch-irc.ts, ws-signaling.ts
  voice/                # WebRTC Opus voice, VAD meter, PTT controller, Smart Auto-Ducking
  providers/            # Zero-touch pluggable media providers
    types.ts            # MediaProviderPlugin & ProviderCapabilities contracts
    registry.ts         # Single declarative enable/order registry
    youtube/
    twitch/
    vkvideo/
    rutube/
    direct-media/       # HLS / DASH / MP4 / shared .vtt-.srt subtitles / dialogue normalizer
    local-file/         # Partial SHA-256 Hash-Match + WebRTC captureStream / getDisplayMedia
    vimeo/              # Reference ~100-line plugin template
    okru/               # Reference ~100-line plugin template
  i18n/                 # Typed en.ts & ru.ts dictionaries + Intl.PluralRules helpers
  theme/                # OKLCH palette generator, Cinema/Light/Telegram theme sync
  ui/                   # Theater/TMA/Landscape layouts, HUD, Queue, Chat, Voice mixer, ConnectionInspector, Options
server/                 # Optional stateless micro-WS signaling worker (<30 MB RAM)
```

---

## `[EXECUTION PLAN & VERIFICATION]`

Build incrementally in complete, tested phases with zero placeholder stubs:

1. **Phase 1 — Architecture Core, OKLCH Design System, `en`/`ru` i18n & `PlatformBridge`:** Initialize workspace, OKLCH color/accent system (no neon-purple slop, full calibrated hue freedom), typed `en`/`ru` localization with Russian pluralization, Web Worker clock, and `PlatformBridge` (`disableVerticalSwipes`, safe-areas, `visualViewport`, `startapp` Base64URL parser).
2. **Phase 2 — Extensible Media Provider Registry:** Implement `MediaProviderPlugin` and all starter adapters (`YouTube`, `Twitch`, `VK Video`, `Rutube`, `Direct HLS/MP4`, `Local File Hash-Match + WebRTC Stream`, `Vimeo`, `OK.ru`), mobile WebView single-gesture audio/autoplay unlocker, aspect-ratio controls (`16:9`/`21:9`/`9:16`), and `Native Controls Passthrough`.
3. **Phase 3 — Host-Centric Sync, Neutral Transports & Native Telemetry:** Implement `HKDF` + `AES-256-GCM` room encryption, `WebRTC DataChannel` (Mesh/Star), **Nostr E2EE** neutral chat & serverless signaling (+ Matrix adapter, WSS tracker fallback, and Twitch IRC live stream chat tab), deterministic Host failover, PLL smooth drift engine, Anti-Spoiler Live Sync, and real `getStats()` `ConnectionInspector`.
4. **Phase 4 — Voice Engine, Auto-Ducking & Complete Options Matrix:** Wire Opus voice (VAD meter, PTT, per-peer mixer), smooth video ducking on speech, Bluetooth audio offset slider, room governance presets, `Wait on Buffering Peers`, smart queue with oEmbed, and 3-2-1 synchronized countdown mode.
5. **Phase 5 — End-to-End Verification:** Verify zero TypeScript errors, clean production build, live two-window sync test (Host + Peer play/pause/seek/PLL drift catch-up, chat over P2P & Nostr fallback, automatic Host migration on Host tab close), instant `EN ↔ RU` switching without text clipping, accent theme switching across multiple hues, and responsive Telegram Mini App portrait layout (`360×740`) with simulated virtual keyboard open.
