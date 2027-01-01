// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { en, I18nProvider, ru } from '../src/i18n';
import { buildRoomShareLinks } from '../src/platform/deeplink';
import type { PeerIdentity, PlatformBridge, TelegramThemeSnapshot } from '../src/platform/types';
import type { RoomSessionController, RoomSessionViewModel } from '../src/sync/types';
import {
  ACCENT_PRESET_LIST,
  buildTelegramSurfaceTokens,
  clampOklchToSrgb,
  computeAccentScale,
  computeThemeBundle,
  contrastRatio,
  hexToOklch,
  hexToRgb,
  isLinearRgbInSrgbGamut,
  oklabToLinearRgb,
  oklchToHex,
  oklchToOklab,
  pickContrastingForeground,
  ThemeProvider,
  type AccentPresetId,
} from '../src/theme';
import { LaunchConsole } from '../src/ui/launch/LaunchConsole';
import { InviteModal } from '../src/ui/modals/InviteModal';
import { OptionsMatrix } from '../src/ui/panels/OptionsMatrix';
import type { StageMediaController } from '../src/ui/types';

const ROOT_DIR = resolve(process.cwd());
const UI_DIR = join(ROOT_DIR, 'src', 'ui');
const STYLES_CSS_PATH = join(ROOT_DIR, 'src', 'styles.css');

function listFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      results.push(...listFilesRecursive(fullPath));
    } else if (st.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

const OKLCH_CSS_RE =
  /^oklch\(\d+\.\d{4}\s+\d+\.\d{4}\s+\d+\.\d(?:\s+\/\s+\d+\.\d{3})?\)$/;
const HEX_RE = /^#[0-9A-F]{6}$/;

function createMockBridge(): PlatformBridge {
  return {
    kind: 'web-pwa',
    init: vi.fn(async () => {}),
    destroy: vi.fn(),
    getIdentity: vi.fn(async () => MOCK_IDENTITY),
    updateDisplayName: vi.fn(async (name: string) => ({ ...MOCK_IDENTITY, displayName: name })),
    signPayload: vi.fn(async () => new Uint8Array(64)),
    verifySignature: vi.fn(async () => true),
    detectPreferredLocale: () => 'en',
    getInitialInvite: () => null,
    buildShareLinks: (invite, options) => buildRoomShareLinks(invite, options),
    getViewportMetrics: () => ({
      width: 1280,
      height: 800,
      stableHeight: 800,
      visualViewportHeight: 800,
      visualViewportOffsetTop: 0,
      keyboardInsetBottom: 0,
      isKeyboardOpen: false,
      isLandscape: true,
      isFullscreen: false,
      safeArea: { top: 0, bottom: 0, left: 0, right: 0 },
      contentSafeArea: { top: 0, bottom: 0, left: 0, right: 0 },
    }),
    onViewportChange: () => () => {},
    getLifecycleState: () => 'active',
    onLifecycleChange: () => () => {},
    getTelegramTheme: () => null,
    onTelegramThemeChange: () => () => {},
    getNetworkInfo: () => ({
      saveData: false,
      effectiveType: '4g',
      isMeteredLikely: false,
    }),
    onNetworkInfoChange: () => () => {},
    setChromeColors: vi.fn(),
    requestFullscreen: vi.fn(async () => false),
    exitFullscreen: vi.fn(async () => {}),
    lockOrientation: vi.fn(async () => false),
    triggerHaptic: vi.fn(),
    setBackButton: () => () => {},
    shareInvite: vi.fn(async () => true),
    copyText: vi.fn(async () => true),
    openExternalLink: vi.fn(),
    supportsDisplayCapture: () => true,
    supportsAlwaysOnTop: () => false,
    setWakeLock: vi.fn(async () => false),
    updateMediaSession: vi.fn(),
  };
}

const MOCK_IDENTITY: PeerIdentity = {
  peerId: 'peer_test_01',
  publicKeyHex: 'a1b2c3d4e5f60123456789abcdef',
  displayName: 'Studio Tester',
  avatarHue: 210,
  platform: 'web-pwa',
  isVerifiedTelegram: false,
};

function createMockSession(): RoomSessionController {
  return {
    createRoom: vi.fn(async () => ({ roomId: 'room1234', roomSecret: 'secret_token_for_testing_only' })),
    joinRoom: vi.fn(async () => {}),
    leaveRoom: vi.fn(async () => {}),
    getViewModel: () => createMockViewModel(),
    subscribe: () => () => {},
    dispatchAction: vi.fn(async () => {}),
    sendChatMessage: vi.fn(async () => {}),
    sendReaction: vi.fn(async () => {}),
    snapToHost: vi.fn(async () => {}),
    setAudioOffsetMs: vi.fn(),
    setDriftStrictness: vi.fn(),
    reportLocalPlaybackState: vi.fn(),
    reportLocalVoiceState: vi.fn(),
    bindMediaPlayer: vi.fn(),
    destroy: vi.fn(),
  };
}

function createMockViewModel(): RoomSessionViewModel {
  return {
    connectionStatus: 'connected',
    roomId: 'room1234',
    roomSecret: 'secret_token_for_testing_only',
    localPeerId: MOCK_IDENTITY.peerId,
    localRole: 'host',
    isHost: true,
    snapshot: {
      roomId: 'room1234',
      lamport: { counter: 1, peerId: MOCK_IDENTITY.peerId },
      hostPeerId: MOCK_IDENTITY.peerId,
      hostEpoch: 1,
      createdAtMs: Date.now(),
      playback: {
        media: null,
        status: 'paused',
        positionSeconds: 0,
        referenceHostTimeMs: Date.now(),
        playbackRate: 1,
        revision: 1,
        updatedByPeerId: MOCK_IDENTITY.peerId,
        waitingForPeerIds: [],
      },
      queue: [],
      history: [],
      participants: [
        {
          peerId: MOCK_IDENTITY.peerId,
          publicKeyHex: MOCK_IDENTITY.publicKeyHex,
          displayName: MOCK_IDENTITY.displayName,
          avatarHue: MOCK_IDENTITY.avatarHue,
          isVerifiedTelegram: MOCK_IDENTITY.isVerifiedTelegram,
          role: 'host',
          joinedAtMs: Date.now(),
          lastSeenAtMs: Date.now(),
          isConnected: true,
          isBuffering: false,
          isInVoice: false,
          isSpeaking: false,
          isVoiceMuted: true,
          driftMs: 0,
        },
      ],
      pendingKnocks: [],
      bans: [],
      governance: {
        preset: 'cinema',
        viewersCanControlPlayback: false,
        viewersCanAddToQueue: false,
        viewersCanVoteSkip: false,
        voteSkipThresholdPct: 51,
        waitOnBufferingPeers: false,
        bufferingWaitThresholdMs: 2000,
        alignLiveDelayToSlowest: false,
        roomLocked: false,
        knockToJoinEnabled: false,
        slowModeSeconds: 0,
        reactionCooldownMs: 1500,
      },
      sharedSubtitles: [],
      activeSubtitleId: null,
      countdown: null,
      recentChat: [],
    },
    diagnostics: {
      driftMs: 12,
      targetPositionSeconds: 0,
      localPositionSeconds: 0,
      liveAlignmentDelaySeconds: 0,
      appliedPlaybackRate: 1,
      activePllTier: 'deadzone',
      isLockedInSync: true,
      clockEstimate: {
        offsetMs: 0,
        rttMs: 12,
        jitterMs: 2,
        sampleCount: 5,
        lastUpdatedAtMs: Date.now(),
      },
      lastHardSeekAtMs: 0,
      hardSeekCooldownMs: 2000,
      audioOffsetMs: 0,
      strictness: 'balanced',
    },
    transportHealth: {
      topology: 'mesh',
      activePrimaryTransport: 'webrtc-dc',
      selfRoute: 'direct-p2p',
      connectedP2PPeers: 0,
      totalKnownPeers: 1,
      isServerlessOnly: true,
      relayFallbackForced: false,
      peers: [],
      relays: [],
    },
    recentAttributions: [],
    recentReactions: [],
    streamChat: [],
  };
}

function createMockStage(): StageMediaController {
  return {
    mountContainerRef: vi.fn(),
    providerInstance: null,
    playbackState: {
      status: 'idle',
      currentTime: 0,
      duration: null,
      playbackRate: 1,
      bufferedAheadSeconds: 0,
      volume: 1,
      muted: false,
      isLive: false,
      autoplayBlocked: false,
      activeQualityId: 'auto',
      activeAudioTrackId: undefined,
    },
    telemetry: null,
    qualityLevels: [],
    audioTracks: [],
    ambientVideoElement: null,
    needsAudioUnlock: false,
    embedBlocked: null,
    localFileStatus: { state: 'idle' },
    broadcastState: {
      active: false,
      config: {
        sourceKind: 'display-media',
        maxWidth: 1280,
        maxHeight: 720,
        maxFps: 30,
        maxBitrateKbps: 3000,
        includeAudio: true,
      },
    },
    onUnlockAudio: vi.fn(),
    onSelectQuality: vi.fn(),
    onSelectAudioTrack: vi.fn(),
    onTogglePiP: vi.fn(),
    onSelectLocalFile: vi.fn(),
    onStartTabCapture: vi.fn(),
    onUpdateBroadcastConfig: vi.fn(),
    onStopBroadcast: vi.fn(),
  };
}

describe('1. OKLCH Parametric Math & WCAG 2.1 Contrast (src/theme/oklch.ts)', () => {
  const presetIds: ReadonlyArray<Exclude<AccentPresetId, 'custom'>> = [
    'crimson',
    'cobalt',
    'cyan',
    'amber',
    'emerald',
    'plum',
  ];

  it('guarantees WCAG 2.1 AA+ (>= 4.5:1) contrast for all 6 presets in both cinema and daylight modes', () => {
    expect(ACCENT_PRESET_LIST.map((p) => p.id)).toEqual(presetIds);

    for (const mode of ['cinema', 'daylight'] as const) {
      for (const preset of presetIds) {
        const bundle = computeThemeBundle(mode, preset, '#E13B48', null);
        const fg = bundle.variables['--kadr-accent-foreground'];
        const accentCss = bundle.variables['--kadr-accent'];

        expect(bundle.accentHex, `${mode}/${preset} accentHex`).toMatch(HEX_RE);
        expect(accentCss, `${mode}/${preset} --kadr-accent`).toMatch(OKLCH_CSS_RE);
        expect(accentCss).not.toContain('NaN');
        expect(bundle.variables['--kadr-accent-hover']).toMatch(OKLCH_CSS_RE);
        expect(bundle.variables['--kadr-accent-active']).toMatch(OKLCH_CSS_RE);
        expect(bundle.variables['--kadr-accent-subtle']).toMatch(OKLCH_CSS_RE);
        expect(bundle.variables['--kadr-accent-border']).toMatch(OKLCH_CSS_RE);

        const ratio = contrastRatio(bundle.accentHex, fg);
        expect(
          bundle.foregroundContrast,
          `${mode}/${preset} reported contrast (${bundle.accentHex} on ${fg})`
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          ratio,
          `${mode}/${preset} computed WCAG 2.1 contrast (${bundle.accentHex} vs ${fg})`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('handles extreme custom hex colors and malformed hex inputs with zero NaN and >= 4.5:1 contrast', () => {
    const customInputs = [
      '#000000',
      '#FFFFFF',
      '#FFFF00',
      '#00FFFF',
      '#FF00FF',
      '#3366FF',
      '#7F7F7F',
      '#F59E0B',
      '#10B981',
      '#abc',
      '00ff88',
      '',
      'not-a-hex',
      '#GGGGGG',
      '#12345',
      '#1234567',
    ];

    for (const mode of ['cinema', 'daylight'] as const) {
      for (const hex of customInputs) {
        const bundle = computeThemeBundle(mode, 'custom', hex, null);
        const fg = bundle.variables['--kadr-accent-foreground'];
        const ratio = contrastRatio(bundle.accentHex, fg);

        expect(bundle.accentHex, `${mode} custom(${hex}) accentHex`).toMatch(HEX_RE);
        expect(bundle.variables['--kadr-accent'], `${mode} custom(${hex}) css`).toMatch(
          OKLCH_CSS_RE
        );
        for (const [k, v] of Object.entries(bundle.variables)) {
          expect(v, `${mode} custom(${hex}) var ${k} must not contain NaN`).not.toContain('NaN');
        }
        expect(
          ratio,
          `${mode} custom(${hex}) -> ${bundle.accentHex} vs ${fg} contrast`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('maintains WCAG 2.1 >= 4.5:1 contrast across the mid-luminance crossover band', () => {
    // Actively probe the exact crossover between #060608 and #FFFFFF (L ~ 0.18336)
    const failingColors: Array<{ hex: string; fg: string; ratio: number }> = [];
    for (let r = 116; r <= 122; r += 1) {
      for (let g = 116; g <= 122; g += 1) {
        for (let b = 116; b <= 122; b += 1) {
          const hex = `#${[r, g, b]
            .map((v) => v.toString(16).padStart(2, '0').toUpperCase())
            .join('')}`;
          const fg = pickContrastingForeground(hex);
          if (fg.ratio < 4.5) {
            failingColors.push({ hex, fg: fg.hex, ratio: fg.ratio });
          }
        }
      }
    }
    expect(
      failingColors,
      `Mid-luminance colors failing WCAG 4.5:1 with current ink pair: ${JSON.stringify(failingColors.slice(0, 5))}`
    ).toEqual([]);
  });

  it('preserves Hex -> OKLCH -> Hex round-trip accuracy within +-1 RGB step and clamps out-of-gamut chroma', () => {
    const samples = [
      '#000000',
      '#FFFFFF',
      '#FF0000',
      '#00FF00',
      '#0000FF',
      '#FFFF00',
      '#00FFFF',
      '#FF00FF',
      '#E13B48',
      '#3B7BFF',
      '#22B8CF',
      '#E5A024',
      '#1EB980',
      '#B854C6',
      '#7F7F7F',
    ];

    for (const hex of samples) {
      const lch = hexToOklch(hex);
      expect(lch, `hexToOklch(${hex})`).not.toBeNull();
      const roundTrip = oklchToHex(lch!);
      const origRgb = hexToRgb(hex)!;
      const rtRgb = hexToRgb(roundTrip)!;
      expect(Math.abs(origRgb.r - rtRgb.r), `${hex} -> ${roundTrip} R`).toBeLessThanOrEqual(1);
      expect(Math.abs(origRgb.g - rtRgb.g), `${hex} -> ${roundTrip} G`).toBeLessThanOrEqual(1);
      expect(Math.abs(origRgb.b - rtRgb.b), `${hex} -> ${roundTrip} B`).toBeLessThanOrEqual(1);
    }

    // Out-of-gamut chroma clamping & NaN/extreme safety
    const extremeTuples = [
      { l: 0.7, c: 0.4, h: 145 },
      { l: 0.5, c: 1.5, h: 265 },
      { l: 0.9, c: 0.35, h: 25 },
      { l: 0.1, c: 0.35, h: 300 },
      { l: 0, c: 0.3, h: 120 },
      { l: 1, c: 0.3, h: 120 },
      { l: Number.NaN, c: Number.NaN, h: Number.NaN },
      { l: 0.6, c: -0.2, h: -45 },
      { l: 0.6, c: 0.25, h: 740 },
    ];

    for (const tuple of extremeTuples) {
      const clamped = clampOklchToSrgb(tuple);
      expect(Number.isFinite(clamped.l)).toBe(true);
      expect(Number.isFinite(clamped.c)).toBe(true);
      expect(Number.isFinite(clamped.h)).toBe(true);
      const lin = oklabToLinearRgb(oklchToOklab(clamped));
      expect(isLinearRgbInSrgbGamut(lin)).toBe(true);

      const scale = computeAccentScale(tuple, 'dark');
      expect(scale.accentHex).toMatch(HEX_RE);
      expect(scale.accent).toMatch(OKLCH_CSS_RE);
      expect(scale.foregroundContrast).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('maps Telegram themeParams (bgColor, secondaryBgColor, textColor, buttonColor) cleanly', () => {
    const darkTg: TelegramThemeSnapshot = {
      colorScheme: 'dark',
      bgColor: '#17212B',
      secondaryBgColor: '#0E1621',
      headerBgColor: '#17212B',
      textColor: '#F5F5F5',
      hintColor: '#708499',
      buttonColor: '#5288C1',
      buttonTextColor: '#FFFFFF',
      sectionSeparatorColor: '#243447',
    };

    const surface = buildTelegramSurfaceTokens(darkTg);
    expect(surface.colorScheme).toBe('dark');
    expect(surface.bgCanvas).toBe('#17212B');
    expect(surface.bgPanel).toBe('#0E1621');
    expect(surface.textPrimary).toBe('#F5F5F5');
    expect(surface.textSecondary).toBe('#708499');

    const bundle = computeThemeBundle('telegram', 'crimson', '#E13B48', darkTg);
    expect(bundle.variables['--kadr-bg-canvas']).toBe('#17212B');
    expect(bundle.variables['--kadr-bg-panel']).toBe('#0E1621');
    expect(bundle.variables['--kadr-text-primary']).toBe('#F5F5F5');
    expect(bundle.headerHex).toBe('#17212B');
    expect(bundle.foregroundContrast).toBeGreaterThanOrEqual(4.5);

    // Light Telegram theme
    const lightTg: TelegramThemeSnapshot = {
      colorScheme: 'light',
      bgColor: '#FFFFFF',
      secondaryBgColor: '#F0F2F5',
      textColor: '#111111',
      buttonColor: '#2481CC',
    };
    const lightBundle = computeThemeBundle('telegram', 'cobalt', '#E13B48', lightTg);
    expect(lightBundle.colorScheme).toBe('light');
    expect(lightBundle.variables['--kadr-bg-canvas']).toBe('#FFFFFF');
    expect(lightBundle.variables['--kadr-bg-panel']).toBe('#F0F2F5');
    expect(lightBundle.variables['--kadr-text-primary']).toBe('#111111');
    expect(lightBundle.foregroundContrast).toBeGreaterThanOrEqual(4.5);

    // Null fallback
    const fallbackSurface = buildTelegramSurfaceTokens(null);
    expect(fallbackSurface.bgCanvas).toBe('#0A0A0C');

    // Telegram buttonColor sync when customAccentHex is empty vs valid
    const tgFromButton = computeThemeBundle('telegram', 'custom', '', darkTg);
    const expectedFromButton = computeAccentScale(hexToOklch('#5288C1')!, 'dark');
    expect(tgFromButton.accentHex).toBe(expectedFromButton.accentHex);
  });
});

describe('2. Static Anti-Slop & Security Scan across src/ui/** and src/styles.css', () => {
  const uiFiles = listFilesRecursive(UI_DIR);
  const scanFiles = [...uiFiles, STYLES_CSS_PATH];

  it('contains zero TODO, FIXME, or Math.random( occurrences across src/ui/** and src/styles.css', () => {
    const violations: string[] = [];
    for (const file of scanFiles) {
      const text = readFileSync(file, 'utf8');
      const lines = text.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/\b(?:TODO|FIXME)\b/.test(line) || line.includes('Math.random(')) {
          violations.push(`${file}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('contains zero forbidden neon-purple SaaS gradient or halo patterns', () => {
    const forbiddenPatterns = [
      /from-indigo-/,
      /via-purple-/,
      /to-pink-/,
      /shadow-purple/,
      /shadow-fuchsia/,
    ];
    const violations: string[] = [];
    for (const file of scanFiles) {
      const text = readFileSync(file, 'utf8');
      const lines = text.split(/\r?\n/);
      lines.forEach((line, idx) => {
        for (const re of forbiddenPatterns) {
          if (re.test(line)) {
            violations.push(`${file}:${idx + 1}: matched ${re} -> ${line.trim()}`);
          }
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('contains zero decorative emojis inside src/ui/** and src/styles.css', () => {
    const emojiRe = /[\u{1F680}\u{2728}\u{1F525}\u{1F389}\u{1F44F}\u{2764}\u{1F602}\u{1F62E}\u{1F3AC}]/u;
    const violations: string[] = [];
    for (const file of scanFiles) {
      const text = readFileSync(file, 'utf8');
      const lines = text.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (emojiRe.test(line)) {
          violations.push(`${file}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('contains zero innerHTML or dangerouslySetInnerHTML usage in src/ui/**', () => {
    const violations: string[] = [];
    for (const file of uiFiles) {
      const text = readFileSync(file, 'utf8');
      const lines = text.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/\binnerHTML\b/.test(line) || /\bdangerouslySetInnerHTML\b/.test(line)) {
          violations.push(`${file}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});

describe('3. Component Render Smoke Check (LaunchConsole, InviteModal, OptionsMatrix)', () => {
  it('renders LaunchConsole in both EN and RU with calibration copy and zero runtime exceptions', () => {
    const bridge = createMockBridge();

    const enHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        preference: 'en',
        children: createElement(ThemeProvider, {
          bridge,
          children: createElement(LaunchConsole, {
            identity: MOCK_IDENTITY,
            bridge,
            recentRooms: [],
            onUpdateDisplayName: vi.fn(),
            onOpenRoom: vi.fn(),
            onJoinInvite: vi.fn(),
            onRemoveRecentRoom: vi.fn(),
            onClearRecentRooms: vi.fn(),
          }),
        }),
      })
    );

    expect(enHtml).toContain(en.common.appName);
    expect(enHtml).toContain(en.launch.subtitle);
    expect(enHtml).toContain(en.launch.inputPlaceholder);
    expect(enHtml).toContain(en.launch.enterRoomEmpty);
    expect(enHtml).toContain(en.launch.noRecentRooms);
    expect(enHtml).toContain('Studio Tester');

    const ruHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        preference: 'ru',
        children: createElement(ThemeProvider, {
          bridge,
          children: createElement(LaunchConsole, {
            identity: MOCK_IDENTITY,
            bridge,
            recentRooms: [],
            onUpdateDisplayName: vi.fn(),
            onOpenRoom: vi.fn(),
            onJoinInvite: vi.fn(),
            onRemoveRecentRoom: vi.fn(),
            onClearRecentRooms: vi.fn(),
          }),
        }),
      })
    );

    expect(ruHtml).toContain(ru.common.appName);
    expect(ruHtml).toContain(ru.launch.subtitle);
    expect(ruHtml).toContain(ru.launch.inputPlaceholder);
    expect(ruHtml).toContain(ru.launch.enterRoomEmpty);
    expect(ruHtml).toContain(ru.launch.noRecentRooms);
  });

  it('renders InviteModal in both EN and RU with Web #k= and TMA ?startapp= byte telemetry', () => {
    const bridge = createMockBridge();
    const invite = { roomId: 'room1234', roomSecret: 'AbCdEf123456_secret-key' };
    const shareLinks = buildRoomShareLinks(invite, {
      webOrigin: 'https://kadr.app',
      tmaBot: 'kadr_bot',
      tmaApp: 'watch',
    });

    for (const locale of ['en', 'ru'] as const) {
      const dict = locale === 'en' ? en : ru;
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          preference: locale,
          children: createElement(ThemeProvider, {
            bridge,
            children: createElement(InviteModal, {
              open: true,
              onClose: vi.fn(),
              bridge,
              invite,
              shareLinks,
            }),
          }),
        })
      );

      expect(html).toContain(dict.invite.title);
      expect(html).toContain(shareLinks.webUrl);
      expect(html).toContain(shareLinks.telegramUrl);
      expect(html).toContain('/ 512 B');
    }
  });

  it('renders OptionsMatrix in both EN and RU with required calibration copy', () => {
    const bridge = createMockBridge();
    const session = createMockSession();
    const viewModel = createMockViewModel();
    const stage = createMockStage();

    for (const locale of ['en', 'ru'] as const) {
      const dict = locale === 'en' ? en : ru;
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          preference: locale,
          children: createElement(ThemeProvider, {
            bridge,
            children: createElement(OptionsMatrix, {
              bridge,
              session,
              viewModel,
              stage,
            }),
          }),
        })
      );

      expect(html).toContain(dict.options.myDeviceTab);
      expect(html).toContain(dict.options.roomRulesTab);
      expect(html).toContain(dict.options.bluetoothOffset);
      expect(html).toContain(dict.sync.strictnessLabel);
    }
  });
});
