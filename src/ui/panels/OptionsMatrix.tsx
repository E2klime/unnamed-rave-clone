import { useRef, useState } from 'react';
import {
  usePreferencesStore,
  type ChatDensity,
  type FullscreenChatPosition,
} from '../../app/preferences-store';
import { useI18n } from '../../i18n';
import type { PlatformBridge } from '../../platform/types';
import { createSubtitleTrackData } from '../../providers/direct-media/subtitles';
import type { AspectFitMode, ResolutionCap } from '../../providers/types';
import type {
  DriftStrictness,
  GovernancePreset,
  GovernanceRules,
  RoomSessionController,
  RoomSessionViewModel,
} from '../../sync/types';
import { useTheme, type ThemeSurfaceMode } from '../../theme';
import { AccentPicker } from '../components/AccentPicker';
import { LocaleSwitch } from '../components/LocaleSwitch';
import {
  KadrButton,
  KadrSegmented,
  KadrSlider,
  KadrSwitch,
} from '../components/Primitives';
import {
  FileVideoIcon,
  PlusIcon,
  ScreenShareIcon,
  SubtitlesIcon,
  TimerIcon,
  TrashIcon,
} from '../icons';
import type { StageMediaController } from '../types';

export interface OptionsMatrixProps {
  readonly bridge: PlatformBridge;
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly stage: StageMediaController;
  readonly onApplyNetworkConfig?: () => void | Promise<void>;
}

function presetToRulesPatch(preset: GovernancePreset): Partial<GovernanceRules> {
  switch (preset) {
    case 'dj-queue':
      return {
        preset: 'dj-queue',
        viewersCanControlPlayback: false,
        viewersCanAddToQueue: true,
        viewersCanVoteSkip: true,
      };
    case 'open-party':
      return {
        preset: 'open-party',
        viewersCanControlPlayback: true,
        viewersCanAddToQueue: true,
        viewersCanVoteSkip: true,
      };
    case 'cinema':
    default:
      return {
        preset: 'cinema',
        viewersCanControlPlayback: false,
        viewersCanAddToQueue: false,
        viewersCanVoteSkip: false,
      };
  }
}

export function OptionsMatrix({
  bridge,
  session,
  viewModel,
  stage,
  onApplyNetworkConfig,
}: OptionsMatrixProps) {
  const { t } = useI18n();
  const {
    themeMode,
    setThemeMode,
    ambientCanvasEnabled,
    setAmbientCanvasEnabled,
    telegramThemeAvailable,
  } = useTheme();

  const prefs = usePreferencesStore();

  const [section, setSection] = useState<'device' | 'room'>('device');
  const [countdownLabel, setCountdownLabel] = useState('');
  const [countdownDuration, setCountdownDuration] = useState(3);
  const [newRelayUrl, setNewRelayUrl] = useState('');
  const [iceUrl, setIceUrl] = useState('');
  const [iceUser, setIceUser] = useState('');
  const [iceCred, setIceCred] = useState('');
  const [networkExpanded, setNetworkExpanded] = useState(false);

  const subInputRef = useRef<HTMLInputElement>(null);
  const hashFileRef = useRef<HTMLInputElement>(null);
  const broadcastFileRef = useRef<HTMLInputElement>(null);

  const snapshot = viewModel.snapshot;
  const governance = snapshot?.governance;
  const isPrivileged = viewModel.localRole === 'host' || viewModel.localRole === 'co-host';

  const patchGovernance = (patch: Partial<GovernanceRules>) => {
    if (!isPrivileged) return;
    void session.dispatchAction({ type: 'setGovernance', patch });
  };

  const handleUploadSubtitle = async (file: File | undefined) => {
    if (!file) return;
    const rawContent = await file.text();
    const track = createSubtitleTrackData({
      id: `sub_${Date.now().toString(36)}`,
      label: file.name.replace(/\.(vtt|srt)$/i, ''),
      rawContent,
      fileName: file.name,
      addedByPeerId: viewModel.localPeerId,
    });
    if (track.cues.length > 0) {
      prefs.updateSubtitleStyle({ enabled: true });
      await session.dispatchAction({ type: 'shareSubtitle', track });
    }
  };

  const handleAddNostrRelay = () => {
    const cleaned = newRelayUrl.trim();
    if (!cleaned.startsWith('wss://')) return;
    if (!prefs.network.nostrRelays.includes(cleaned)) {
      prefs.updateNetworkConfig({
        nostrRelays: [...prefs.network.nostrRelays, cleaned],
      });
    }
    setNewRelayUrl('');
  };

  const handleAddIceServer = () => {
    const cleaned = iceUrl.trim();
    if (!cleaned) return;
    prefs.addCustomIceServer({
      urls: cleaned,
      username: iceUser.trim() || undefined,
      credential: iceCred.trim() || undefined,
    });
    setIceUrl('');
    setIceUser('');
    setIceCred('');
  };

  const surfaceOptions: Array<{ value: ThemeSurfaceMode; label: string }> = [
    { value: 'cinema', label: t('theme.surface.cinema') },
    { value: 'daylight', label: t('theme.surface.daylight') },
    ...(telegramThemeAvailable
      ? [{ value: 'telegram' as const, label: t('theme.surface.telegram') }]
      : []),
  ];

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Clean Top Split: My Device vs Room Rules */}
      <div className="shrink-0 px-3 py-2 border-b border-[var(--kadr-border-hairline)]">
        <KadrSegmented
          size="xs"
          className="w-full"
          value={section}
          onChange={setSection}
          options={[
            { value: 'device', label: t('options.myDeviceTab') },
            { value: 'room', label: t('options.roomRulesTab') },
          ]}
        />
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto kadr-scroll p-3 space-y-4">
        {section === 'device' ? (
          <>
            {/* Appearance & Locale */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--kadr-text-primary)]">
                  {t('options.appearanceTab')}
                </span>
                <LocaleSwitch />
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11px] text-[var(--kadr-text-secondary)]">
                  {t('theme.surfaceLabel')}
                </span>
                <KadrSegmented
                  size="xs"
                  className="w-full"
                  value={themeMode}
                  onChange={setThemeMode}
                  options={surfaceOptions}
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-[var(--kadr-text-secondary)]">
                  {t('theme.accentLabel')}
                </span>
                <AccentPicker compact />
              </div>

              <KadrSwitch
                checked={ambientCanvasEnabled}
                onChange={setAmbientCanvasEnabled}
                label={t('theme.ambientEdge')}
                description={t('theme.ambientEdgeDesc')}
              />
            </section>

            {/* Sync, Bluetooth Audio Offset & Playback */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2.5">
              <KadrSlider
                label={t('options.bluetoothOffset')}
                description={t('options.bluetoothOffsetDesc')}
                min={-1000}
                max={2000}
                step={25}
                value={prefs.bluetoothAudioOffsetMs}
                valueDisplay={`${prefs.bluetoothAudioOffsetMs >= 0 ? '+' : ''}${prefs.bluetoothAudioOffsetMs} ms`}
                onChange={(val) => {
                  prefs.setBluetoothAudioOffsetMs(val);
                  session.setAudioOffsetMs(val);
                }}
                onReset={() => {
                  prefs.setBluetoothAudioOffsetMs(0);
                  session.setAudioOffsetMs(0);
                }}
              />

              <div className="space-y-1.5 pt-1 border-t border-[var(--kadr-border-hairline)]">
                <span className="block text-xs font-medium text-[var(--kadr-text-primary)]">
                  {t('sync.strictnessLabel')}
                </span>
                <div
                  role="tablist"
                  className="flex flex-wrap gap-1 rounded-md bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] p-0.5"
                >
                  {(
                    [
                      { value: 'strict', label: t('sync.strictnessStrict') },
                      { value: 'balanced', label: t('sync.strictnessBalanced') },
                      { value: 'relaxed', label: t('sync.strictnessRelaxed') },
                    ] as ReadonlyArray<{ value: DriftStrictness; label: string }>
                  ).map((opt) => {
                    const selected = prefs.driftStrictness === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => {
                          prefs.updatePreferences({ driftStrictness: opt.value });
                          session.setDriftStrictness(opt.value);
                        }}
                        className={`flex-1 min-w-fit inline-flex items-center justify-center rounded-[5px] px-2 py-1 text-[11px] leading-tight text-center whitespace-nowrap kadr-transition-fast cursor-pointer ${
                          selected
                            ? 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)] font-medium border border-[var(--kadr-border-strong)]'
                            : 'text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] border border-transparent'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Resolution Cap */}
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--kadr-border-hairline)]">
                <span className="text-xs font-medium text-[var(--kadr-text-primary)]">
                  {t('options.resolutionCap')}
                </span>
                <select
                  value={prefs.maxResolutionCap}
                  onChange={(e) => {
                    const cap = e.target.value as ResolutionCap;
                    prefs.updatePreferences({ maxResolutionCap: cap });
                    stage.providerInstance?.setMaxResolutionCap?.(cap);
                  }}
                  className="h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)] focus:outline-none focus:border-[var(--kadr-accent)]"
                >
                  <option value="auto">{t('options.resAuto')}</option>
                  <option value="360p">{t('options.res360')}</option>
                  <option value="480p">{t('options.res480')}</option>
                  <option value="720p">{t('options.res720')}</option>
                  <option value="1080p">{t('options.res1080')}</option>
                  <option value="max">{t('options.resMax')}</option>
                </select>
              </div>

              {/* Aspect Ratio Fit */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-[var(--kadr-text-primary)]">
                  {t('options.aspectRatioLabel')}
                </span>
                <KadrSegmented<AspectFitMode>
                  size="xs"
                  className="w-full"
                  value={prefs.aspectFitMode}
                  onChange={(mode) => {
                    prefs.updatePreferences({ aspectFitMode: mode });
                    stage.providerInstance?.setAspectFitMode?.(mode);
                  }}
                  options={[
                    { value: 'fit', label: t('hud.aspectFit') },
                    { value: 'fill', label: t('hud.aspectFill') },
                    { value: 'vertical-stage', label: t('hud.aspectVertical') },
                  ]}
                />
              </div>

              <KadrSwitch
                checked={prefs.autoCellularDataSaver}
                onChange={(autoCellularDataSaver) =>
                  prefs.updatePreferences({ autoCellularDataSaver })
                }
                label={t('options.cellularDataSaver')}
                description={t('options.cellularDataSaverDesc')}
              />

              <KadrSwitch
                checked={prefs.audioOnlyMode}
                onChange={(audioOnlyMode) => {
                  prefs.updatePreferences({ audioOnlyMode });
                  stage.providerInstance?.setAudioOnlyMode?.(audioOnlyMode);
                }}
                label={t('hud.audioOnly')}
                description={t('hud.audioOnlyDesc')}
              />

              <KadrSwitch
                checked={prefs.dialogueNormalizerEnabled}
                onChange={(dialogueNormalizerEnabled) => {
                  prefs.updatePreferences({ dialogueNormalizerEnabled });
                  stage.providerInstance?.setDialogueNormalizer?.(dialogueNormalizerEnabled);
                }}
                label={t('options.dialogueNormalizer')}
                description={t('options.dialogueNormalizerDesc')}
              />
            </section>

            {/* Subtitles Styling & Loader */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--kadr-text-primary)]">
                  {t('options.subtitlesSection')}
                </span>
                <div>
                  <input
                    ref={subInputRef}
                    type="file"
                    accept=".vtt,.srt,text/vtt"
                    className="hidden"
                    onChange={(e) => {
                      void handleUploadSubtitle(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <KadrButton
                    size="xs"
                    variant="secondary"
                    onClick={() => subInputRef.current?.click()}
                  >
                    <SubtitlesIcon size={12} />
                    <span>{t('options.uploadSubtitles')}</span>
                  </KadrButton>
                </div>
              </div>

              <KadrSlider
                label={t('options.subtitleFontSize')}
                min={12}
                max={38}
                step={1}
                value={prefs.subtitleStyle.fontSizePx}
                valueDisplay={`${prefs.subtitleStyle.fontSizePx} px`}
                onChange={(fontSizePx) => prefs.updateSubtitleStyle({ fontSizePx })}
              />
              <KadrSlider
                label={t('options.subtitlePosition')}
                min={2}
                max={32}
                step={1}
                value={prefs.subtitleStyle.bottomOffsetPct}
                valueDisplay={`${prefs.subtitleStyle.bottomOffsetPct}%`}
                onChange={(bottomOffsetPct) => prefs.updateSubtitleStyle({ bottomOffsetPct })}
              />
              <KadrSlider
                label={t('options.subtitleBgOpacity')}
                min={0}
                max={100}
                step={5}
                value={Math.round(prefs.subtitleStyle.backgroundOpacity * 100)}
                valueDisplay={`${Math.round(prefs.subtitleStyle.backgroundOpacity * 100)}%`}
                onChange={(pct) => prefs.updateSubtitleStyle({ backgroundOpacity: pct / 100 })}
              />
              <KadrSlider
                label={t('options.subtitleTimeOffset')}
                min={-10}
                max={10}
                step={0.25}
                value={prefs.subtitleStyle.timeOffsetSeconds}
                valueDisplay={`${prefs.subtitleStyle.timeOffsetSeconds >= 0 ? '+' : ''}${prefs.subtitleStyle.timeOffsetSeconds.toFixed(2)} s`}
                onChange={(timeOffsetSeconds) => prefs.updateSubtitleStyle({ timeOffsetSeconds })}
                onReset={() => prefs.updateSubtitleStyle({ timeOffsetSeconds: 0 })}
              />
            </section>

            {/* Visual Comfort & Chat Preferences */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2">
              <KadrSwitch
                checked={prefs.fullscreenChatOverlay}
                onChange={(fullscreenChatOverlay) =>
                  prefs.updatePreferences({ fullscreenChatOverlay })
                }
                label={t('chat.floatingChat')}
              />
              {prefs.fullscreenChatOverlay ? (
                <>
                  <KadrSlider
                    label={t('chat.floatingChatOpacity')}
                    min={20}
                    max={100}
                    step={5}
                    value={Math.round(prefs.fullscreenChatOpacity * 100)}
                    valueDisplay={`${Math.round(prefs.fullscreenChatOpacity * 100)}%`}
                    onChange={(pct) =>
                      prefs.updatePreferences({ fullscreenChatOpacity: pct / 100 })
                    }
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-[var(--kadr-text-secondary)]">
                      {t('chat.floatingChatPosition')}
                    </span>
                    <select
                      value={prefs.fullscreenChatPosition}
                      onChange={(e) =>
                        prefs.updatePreferences({
                          fullscreenChatPosition: e.target.value as FullscreenChatPosition,
                        })
                      }
                      className="h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)]"
                    >
                      <option value="bottom-left">{t('chat.positionBottomLeft')}</option>
                      <option value="bottom-right">{t('chat.positionBottomRight')}</option>
                      <option value="top-left">{t('chat.positionTopLeft')}</option>
                    </select>
                  </div>
                </>
              ) : null}

              <div className="space-y-1 pt-1">
                <span className="block text-xs text-[var(--kadr-text-secondary)]">
                  {t('chat.densityLabel')}
                </span>
                <KadrSegmented<ChatDensity>
                  size="xs"
                  className="w-full"
                  value={prefs.chatDensity}
                  onChange={(chatDensity) => prefs.updatePreferences({ chatDensity })}
                  options={[
                    { value: 'comfortable', label: t('chat.densityComfortable') },
                    { value: 'compact', label: t('chat.densityCompact') },
                  ]}
                />
              </div>

              <KadrSwitch
                checked={prefs.muteFloatingReactions}
                onChange={(muteFloatingReactions) =>
                  prefs.updatePreferences({ muteFloatingReactions })
                }
                label={t('chat.muteReactions')}
              />
            </section>

            {/* BYO Network Config (Collapsible Advanced Section) */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--kadr-text-primary)]">
                  {t('options.networkTab')}
                </span>
                <KadrButton
                  size="xs"
                  variant="ghost"
                  onClick={() => setNetworkExpanded((v) => !v)}
                >
                  {networkExpanded ? t('common.collapse') : t('common.expand')}
                </KadrButton>
              </div>

              {networkExpanded ? (
                <div className="space-y-3 pt-1">
                  {/* Signaling Mode */}
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[var(--kadr-text-secondary)]">
                      {t('options.signalingModeLabel')}
                    </label>
                    <select
                      value={prefs.network.signalingMode}
                      onChange={(e) =>
                        prefs.updateNetworkConfig({
                          signalingMode: e.target.value as 'hybrid' | 'serverless' | 'micro-ws',
                        })
                      }
                      className="w-full h-8 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)]"
                    >
                      <option value="hybrid">{t('options.signalingHybrid')}</option>
                      <option value="serverless">{t('options.signalingServerless')}</option>
                      <option value="micro-ws">{t('options.signalingMicroWs')}</option>
                    </select>
                  </div>

                  {/* Micro-WS Signaling URL */}
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[var(--kadr-text-secondary)]">
                      {t('options.signalingUrlLabel')}
                    </label>
                    <input
                      type="text"
                      value={prefs.network.signalingServerUrl}
                      onChange={(e) =>
                        prefs.updateNetworkConfig({ signalingServerUrl: e.target.value })
                      }
                      className="tabular-nums w-full h-8 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)]"
                    />
                  </div>

                  {/* Nostr Relays */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] text-[var(--kadr-text-secondary)]">
                      {t('options.nostrRelaysLabel')}
                    </div>
                    <ul className="space-y-1">
                      {prefs.network.nostrRelays.map((url) => (
                        <li
                          key={url}
                          className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-[11px]"
                        >
                          <span className="tabular-nums truncate">{url}</span>
                          <button
                            type="button"
                            onClick={() =>
                              prefs.updateNetworkConfig({
                                nostrRelays: prefs.network.nostrRelays.filter((r) => r !== url),
                              })
                            }
                            aria-label={t('common.remove')}
                            className="text-[var(--kadr-text-muted)] hover:text-[var(--kadr-status-danger)] cursor-pointer"
                          >
                            <TrashIcon size={12} />
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={newRelayUrl}
                        onChange={(e) => setNewRelayUrl(e.target.value)}
                        placeholder="wss://relay.example.com"
                        className="tabular-nums min-w-0 flex-1 h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs"
                      />
                      <KadrButton size="xs" variant="secondary" onClick={handleAddNostrRelay}>
                        <PlusIcon size={12} />
                        <span>{t('options.addRelay')}</span>
                      </KadrButton>
                    </div>
                  </div>

                  <KadrSwitch
                    checked={prefs.network.enableTrackerFallback}
                    onChange={(enableTrackerFallback) =>
                      prefs.updateNetworkConfig({ enableTrackerFallback })
                    }
                    label={t('options.trackerFallbackLabel')}
                  />

                  {/* Matrix Bridge */}
                  <div className="space-y-1.5 pt-2 border-t border-[var(--kadr-border-hairline)]">
                    <KadrSwitch
                      checked={prefs.network.matrix.enabled}
                      onChange={(enabled) => prefs.updateMatrixConfig({ enabled })}
                      label={t('options.matrixEnable')}
                    />
                    {prefs.network.matrix.enabled ? (
                      <div className="space-y-1.5">
                        <input
                          type="text"
                          value={prefs.network.matrix.homeserverUrl}
                          onChange={(e) =>
                            prefs.updateMatrixConfig({ homeserverUrl: e.target.value })
                          }
                          placeholder={t('options.matrixHomeserver')}
                          className="w-full h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs"
                        />
                        <input
                          type="text"
                          value={prefs.network.matrix.roomIdOrAlias}
                          onChange={(e) =>
                            prefs.updateMatrixConfig({ roomIdOrAlias: e.target.value })
                          }
                          placeholder={t('options.matrixRoomId')}
                          className="w-full h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs"
                        />
                        <input
                          type="password"
                          value={prefs.network.matrix.accessToken ?? ''}
                          onChange={(e) =>
                            prefs.updateMatrixConfig({ accessToken: e.target.value })
                          }
                          placeholder={t('options.matrixToken')}
                          className="w-full h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs"
                        />
                      </div>
                    ) : null}
                  </div>

                  {/* Custom STUN / TURN ICE Servers */}
                  <div className="space-y-1.5 pt-2 border-t border-[var(--kadr-border-hairline)]">
                    <div className="text-[11px] font-medium text-[var(--kadr-text-secondary)]">
                      {t('options.iceServersSection')}
                    </div>
                    {prefs.network.customIceServers.map((srv) => (
                      <div
                        key={srv.id}
                        className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-[11px]"
                      >
                        <span className="tabular-nums truncate">
                          {Array.isArray(srv.urls) ? srv.urls[0] : srv.urls}
                        </span>
                        <button
                          type="button"
                          onClick={() => prefs.removeCustomIceServer(srv.id)}
                          aria-label={t('common.remove')}
                          className="text-[var(--kadr-text-muted)] hover:text-[var(--kadr-status-danger)] cursor-pointer"
                        >
                          <TrashIcon size={12} />
                        </button>
                      </div>
                    ))}
                    <div className="space-y-1">
                      <input
                        type="text"
                        value={iceUrl}
                        onChange={(e) => setIceUrl(e.target.value)}
                        placeholder={t('options.iceUrlPlaceholder')}
                        className="tabular-nums w-full h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs"
                      />
                      <div className="grid grid-cols-2 gap-1">
                        <input
                          type="text"
                          value={iceUser}
                          onChange={(e) => setIceUser(e.target.value)}
                          placeholder={t('options.iceUsernamePlaceholder')}
                          className="h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs"
                        />
                        <input
                          type="password"
                          value={iceCred}
                          onChange={(e) => setIceCred(e.target.value)}
                          placeholder={t('options.iceCredentialPlaceholder')}
                          className="h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs"
                        />
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <KadrButton size="xs" variant="secondary" onClick={handleAddIceServer}>
                          <PlusIcon size={12} />
                          <span>{t('options.addIceServer')}</span>
                        </KadrButton>
                        {onApplyNetworkConfig ? (
                          <KadrButton
                            size="xs"
                            variant="primary"
                            onClick={() => void onApplyNetworkConfig()}
                          >
                            {t('common.apply')}
                          </KadrButton>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        ) : (
          /* ROOM RULES SECTION */
          <>
            {!isPrivileged ? (
              <div className="rounded-lg px-3 py-2 text-xs bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-[var(--kadr-text-secondary)]">
                {t('options.hostOnlyNotice')}
              </div>
            ) : null}

            {/* Governance Presets & Granular Toggles */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2.5">
              <div className="text-xs font-semibold text-[var(--kadr-text-primary)]">
                {t('options.governancePresetLabel')}
              </div>
              <KadrSegmented<GovernancePreset>
                size="xs"
                className="w-full"
                disabled={!isPrivileged}
                value={governance?.preset ?? 'cinema'}
                onChange={(preset) => patchGovernance(presetToRulesPatch(preset))}
                options={[
                  { value: 'cinema', label: t('options.presetCinema') },
                  { value: 'dj-queue', label: t('options.presetDjQueue') },
                  { value: 'open-party', label: t('options.presetOpenParty') },
                ]}
              />

              <KadrSwitch
                disabled={!isPrivileged}
                checked={Boolean(governance?.viewersCanControlPlayback)}
                onChange={(viewersCanControlPlayback) =>
                  patchGovernance({ viewersCanControlPlayback })
                }
                label={t('options.viewersCanControl')}
              />
              <KadrSwitch
                disabled={!isPrivileged}
                checked={Boolean(governance?.viewersCanAddToQueue)}
                onChange={(viewersCanAddToQueue) => patchGovernance({ viewersCanAddToQueue })}
                label={t('options.viewersCanQueue')}
              />
              <KadrSwitch
                disabled={!isPrivileged}
                checked={Boolean(governance?.viewersCanVoteSkip)}
                onChange={(viewersCanVoteSkip) => patchGovernance({ viewersCanVoteSkip })}
                label={t('options.viewersCanVoteSkip')}
              />

              {governance?.viewersCanVoteSkip ? (
                <KadrSlider
                  disabled={!isPrivileged}
                  label={t('options.voteSkipThreshold')}
                  min={25}
                  max={100}
                  step={5}
                  value={governance.voteSkipThresholdPct}
                  valueDisplay={`${governance.voteSkipThresholdPct}%`}
                  onChange={(voteSkipThresholdPct) =>
                    patchGovernance({ voteSkipThresholdPct })
                  }
                />
              ) : null}

              <div className="pt-1 border-t border-[var(--kadr-border-hairline)] space-y-1">
                <KadrSwitch
                  disabled={!isPrivileged}
                  checked={Boolean(governance?.waitOnBufferingPeers)}
                  onChange={(waitOnBufferingPeers) => patchGovernance({ waitOnBufferingPeers })}
                  label={t('options.waitOnBuffering')}
                  description={t('options.waitOnBufferingDesc')}
                />
                <KadrSwitch
                  disabled={!isPrivileged}
                  checked={Boolean(governance?.alignLiveDelayToSlowest)}
                  onChange={(alignLiveDelayToSlowest) =>
                    patchGovernance({ alignLiveDelayToSlowest })
                  }
                  label={t('options.alignLiveDelay')}
                  description={t('options.alignLiveDelayDesc')}
                />
              </div>
            </section>

            {/* 3-2-1 Sync Countdown Launcher */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2.5">
              <div className="flex items-center gap-2">
                <TimerIcon size={14} className="text-[var(--kadr-accent)] shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--kadr-text-primary)]">
                    {t('countdown.title')}
                  </div>
                  <div className="text-[11px] text-[var(--kadr-text-muted)] leading-snug">
                    {t('countdown.subtitle')}
                  </div>
                </div>
              </div>

              <input
                type="text"
                disabled={!isPrivileged}
                value={countdownLabel}
                onChange={(e) => setCountdownLabel(e.target.value)}
                placeholder={t('countdown.labelPlaceholder')}
                className="w-full h-8 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)] placeholder:text-[var(--kadr-text-muted)] disabled:opacity-50"
              />

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  {[3, 5, 10].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      disabled={!isPrivileged}
                      onClick={() => setCountdownDuration(sec)}
                      className={`tabular-nums h-7 px-2.5 rounded text-xs border cursor-pointer disabled:opacity-45 ${
                        countdownDuration === sec
                          ? 'bg-[var(--kadr-accent-subtle)] border-[var(--kadr-accent-border)] text-[var(--kadr-text-primary)] font-medium'
                          : 'bg-[var(--kadr-bg-panel)] border-[var(--kadr-border-hairline)] text-[var(--kadr-text-secondary)]'
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>

                {snapshot?.countdown?.active ? (
                  <KadrButton
                    size="xs"
                    variant="danger"
                    disabled={!isPrivileged}
                    onClick={() => void session.dispatchAction({ type: 'cancelCountdown' })}
                  >
                    {t('countdown.cancel')}
                  </KadrButton>
                ) : (
                  <KadrButton
                    size="xs"
                    variant="primary"
                    disabled={!isPrivileged}
                    onClick={() =>
                      void session.dispatchAction({
                        type: 'startCountdown',
                        label: countdownLabel.trim() || t('countdown.defaultLabel'),
                        durationSeconds: countdownDuration,
                      })
                    }
                  >
                    {t('countdown.start')}
                  </KadrButton>
                )}
              </div>
            </section>

            {/* Local File Hash-Match / Host WebRTC Stream / Tab Share */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2">
              <div className="text-xs font-semibold text-[var(--kadr-text-primary)]">
                {t('localFile.title')}
              </div>

              <input
                ref={hashFileRef}
                type="file"
                accept="video/*,audio/*,.mkv,.webm,.mp4"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void stage.onSelectLocalFile(f, 'hash-match');
                  e.target.value = '';
                }}
              />
              <input
                ref={broadcastFileRef}
                type="file"
                accept="video/*,audio/*,.mkv,.webm,.mp4"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void stage.onSelectLocalFile(f, 'webrtc-broadcast');
                  e.target.value = '';
                }}
              />

              <div className="flex flex-wrap gap-1.5">
                <KadrButton
                  size="xs"
                  variant="secondary"
                  disabled={!isPrivileged}
                  onClick={() => hashFileRef.current?.click()}
                  title={t('localFile.modeHashMatchDesc')}
                >
                  <FileVideoIcon size={12} />
                  <span>{t('localFile.modeHashMatch')}</span>
                </KadrButton>
                <KadrButton
                  size="xs"
                  variant="secondary"
                  disabled={!isPrivileged}
                  onClick={() => broadcastFileRef.current?.click()}
                  title={t('localFile.modeWebRtcStreamDesc')}
                >
                  <FileVideoIcon size={12} />
                  <span>{t('localFile.modeWebRtcStream')}</span>
                </KadrButton>
                {bridge.supportsDisplayCapture() ? (
                  <KadrButton
                    size="xs"
                    variant={stage.broadcastState.active ? 'danger' : 'secondary'}
                    disabled={!isPrivileged}
                    onClick={() =>
                      stage.broadcastState.active
                        ? void stage.onStopBroadcast()
                        : void stage.onStartTabCapture()
                    }
                  >
                    <ScreenShareIcon size={12} />
                    <span>
                      {stage.broadcastState.active
                        ? t('localFile.stopBroadcast')
                        : t('localFile.modeTabShare')}
                    </span>
                  </KadrButton>
                ) : null}
              </div>
            </section>

            {/* Moderation & Privacy Rules */}
            <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-2">
              <KadrSwitch
                disabled={!isPrivileged}
                checked={Boolean(governance?.roomLocked)}
                onChange={(roomLocked) => patchGovernance({ roomLocked })}
                label={t('options.roomLock')}
                description={t('options.roomLockDesc')}
              />
              <KadrSwitch
                disabled={!isPrivileged}
                checked={Boolean(governance?.knockToJoinEnabled)}
                onChange={(knockToJoinEnabled) => patchGovernance({ knockToJoinEnabled })}
                label={t('options.knockToJoin')}
                description={t('options.knockToJoinDesc')}
              />

              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="text-xs text-[var(--kadr-text-secondary)]">
                  {t('options.slowMode')}
                </span>
                <select
                  disabled={!isPrivileged}
                  value={governance?.slowModeSeconds ?? 0}
                  onChange={(e) =>
                    patchGovernance({ slowModeSeconds: Number(e.target.value) })
                  }
                  className="tabular-nums h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs disabled:opacity-50"
                >
                  <option value={0}>{t('options.slowModeOff')}</option>
                  <option value={3}>3 s</option>
                  <option value={5}>5 s</option>
                  <option value={15}>15 s</option>
                  <option value={30}>30 s</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--kadr-text-secondary)]">
                  {t('options.reactionCooldownLabel')}
                </span>
                <select
                  disabled={!isPrivileged}
                  value={governance?.reactionCooldownMs ?? 1500}
                  onChange={(e) =>
                    patchGovernance({ reactionCooldownMs: Number(e.target.value) })
                  }
                  className="tabular-nums h-7 px-2 rounded bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs disabled:opacity-50"
                >
                  <option value={500}>0.5 s</option>
                  <option value={1500}>1.5 s</option>
                  <option value={3000}>3 s</option>
                  <option value={5000}>5 s</option>
                </select>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
