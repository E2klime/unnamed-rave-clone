import { useEffect, useState } from 'react';
import { usePreferencesStore } from '../../app/preferences-store';
import { useI18n } from '../../i18n';
import type { PlatformBridge } from '../../platform/types';
import type {
  ParticipantState,
  RoomSessionController,
  RoomSessionViewModel,
} from '../../sync/types';
import type { VoiceEngine, VoiceEngineState } from '../../voice/types';
import {
  KadrAvatar,
  KadrButton,
  KadrSegmented,
  KadrSlider,
  KadrSwitch,
} from '../components/Primitives';
import {
  CheckIcon,
  CloseIcon,
  MicIcon,
  MicOffIcon,
  ShieldCheckIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from '../icons';

export interface VoicePeoplePanelProps {
  readonly bridge: PlatformBridge;
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly voiceEngine: VoiceEngine;
  readonly voiceState: VoiceEngineState;
}

function dbToPercent(db: number): number {
  // Map -70..0 dBFS cleanly to 0..100%
  return Math.max(0, Math.min(100, ((db + 70) / 70) * 100));
}

function formatKeyCode(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}

export function VoicePeoplePanel({
  bridge,
  session,
  viewModel,
  voiceEngine,
  voiceState,
}: VoicePeoplePanelProps) {
  const { t, formatCount } = useI18n();
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);
  const updateVoiceProcessing = usePreferencesStore((s) => s.updateVoiceProcessing);
  const updateAutoDucking = usePreferencesStore((s) => s.updateAutoDucking);

  const [capturingPttKey, setCapturingPttKey] = useState(false);
  const [joiningVoice, setJoiningVoice] = useState(false);

  const snapshot = viewModel.snapshot;
  const participants = snapshot?.participants ?? [];
  const pendingKnocks = snapshot?.pendingKnocks ?? [];
  const bans = snapshot?.bans ?? [];

  const isHost = viewModel.localRole === 'host';
  const isPrivileged = viewModel.localRole === 'host' || viewModel.localRole === 'co-host';

  // Capture desktop Push-to-Talk hotkey
  useEffect(() => {
    if (!capturingPttKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code !== 'Escape') {
        voiceEngine.setPttKeybind(e.code);
        updatePreferences({ pttKeybind: e.code });
      }
      setCapturingPttKey(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturingPttKey, voiceEngine, updatePreferences]);

  const handleToggleJoinVoice = async () => {
    if (joiningVoice) return;
    if (voiceState.joined) {
      voiceEngine.leaveVoice();
      session.reportLocalVoiceState(false, false, true);
      return;
    }
    setJoiningVoice(true);
    try {
      await voiceEngine.unlockAudioContext();
      // Opt-in voice joins muted by default
      const stream = await voiceEngine.joinVoice(true);
      if (stream) {
        session.reportLocalVoiceState(true, false, true);
      }
    } finally {
      setJoiningVoice(false);
    }
  };

  const handleToggleMicMute = () => {
    const nextMuted = !voiceState.localMuted;
    bridge.triggerHaptic('selection');
    voiceEngine.setLocalMuted(nextMuted);
    session.reportLocalVoiceState(voiceState.joined, !nextMuted && voiceState.isLocalSpeaking, nextMuted);
  };

  const handlePttPress = (pressed: boolean) => {
    bridge.triggerHaptic(pressed ? 'medium' : 'light');
    voiceEngine.setPttPressed(pressed);
  };

  const levelPct = dbToPercent(voiceState.localLevelDb);
  const thresholdPct = dbToPercent(voiceState.vadThresholdDb);

  const canModerate = (target: ParticipantState): boolean => {
    if (target.peerId === viewModel.localPeerId) return false;
    if (isHost) return true;
    if (viewModel.localRole === 'co-host' && target.role === 'viewer') return true;
    return false;
  };

  return (
    <div className="h-full min-h-0 overflow-y-auto kadr-scroll p-3 space-y-4">
      {/* Voice Channel Section */}
      <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-xs font-semibold text-[var(--kadr-text-primary)]">
              {t('voice.title')}
            </h3>
            <span className="text-[11px] text-[var(--kadr-text-muted)]">
              {voiceState.joined
                ? voiceState.localMuted
                  ? t('voice.muted')
                  : voiceState.isLocalSpeaking
                    ? t('voice.speaking')
                    : t('voice.inVoice')
                : t('voice.notInVoice')}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {voiceState.joined ? (
              <KadrButton
                size="xs"
                variant={voiceState.localMuted ? 'secondary' : 'primary'}
                onClick={handleToggleMicMute}
                aria-label={t('a11y.micToggle')}
              >
                {voiceState.localMuted ? <MicOffIcon size={13} /> : <MicIcon size={13} />}
                <span>{voiceState.localMuted ? t('voice.unmuteMic') : t('voice.muteMic')}</span>
              </KadrButton>
            ) : null}
            <KadrButton
              size="xs"
              variant={voiceState.joined ? 'danger' : 'primary'}
              disabled={joiningVoice}
              onClick={() => void handleToggleJoinVoice()}
            >
              {voiceState.joined ? t('voice.leaveVoice') : t('voice.joinVoice')}
            </KadrButton>
          </div>
        </div>

        {voiceState.permissionError ? (
          <div className="rounded px-2.5 py-1.5 text-[11px] bg-[color-mix(in_oklch,var(--kadr-status-danger)_14%,transparent)] text-[var(--kadr-status-danger)]">
            {t('voice.micPermissionDenied')}
          </div>
        ) : null}

        {/* Input Mode: VAD vs PTT */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--kadr-text-secondary)]">
              {t('voice.inputModeLabel')}
            </span>
          </div>
          <KadrSegmented
            size="xs"
            className="w-full"
            value={voiceState.inputMode}
            onChange={(mode) => {
              voiceEngine.setInputMode(mode);
              updatePreferences({ voiceInputMode: mode });
            }}
            options={[
              { value: 'vad', label: t('voice.modeVad') },
              { value: 'ptt', label: t('voice.modePtt') },
            ]}
          />
        </div>

        {/* Live dB Meter + Interactive Draggable VAD Threshold Slider */}
        {voiceState.inputMode === 'vad' ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[var(--kadr-text-secondary)]">{t('voice.vadThreshold')}</span>
              <span className="tabular-nums text-[var(--kadr-text-muted)]">
                {Math.round(voiceState.localLevelDb)} dB / {Math.round(voiceState.vadThresholdDb)} dB
              </span>
            </div>
            <div className="relative h-5 flex items-center">
              {/* Background Track */}
              <div className="pointer-events-none absolute left-0 right-0 h-2 rounded-full bg-[var(--kadr-bg-elevated)] overflow-hidden border border-[var(--kadr-border-hairline)]">
                <div
                  className="h-full kadr-transition-fast"
                  style={{
                    width: `${levelPct}%`,
                    backgroundColor: voiceState.isLocalSpeaking
                      ? 'var(--kadr-voice-ring)'
                      : 'var(--kadr-text-muted)',
                  }}
                />
              </div>
              {/* Threshold gate hairline */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 bottom-0.5 w-[2px] bg-[var(--kadr-accent)] z-10"
                style={{ left: `${thresholdPct}%` }}
              />
              {/* Draggable range overlay */}
              <input
                type="range"
                min={-70}
                max={-10}
                step={1}
                aria-label={t('voice.vadThreshold')}
                value={voiceState.vadThresholdDb}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  voiceEngine.setVadThresholdDb(val);
                  updatePreferences({ vadThresholdDb: val });
                }}
                className="kadr-range relative z-20 w-full opacity-90"
              />
            </div>
          </div>
        ) : (
          /* Push-to-Talk Hotkey + Hold Button */
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--kadr-text-secondary)]">
                {t('voice.pttKeybind')}
              </span>
              <KadrButton
                size="xs"
                variant={capturingPttKey ? 'primary' : 'secondary'}
                onClick={() => setCapturingPttKey((v) => !v)}
              >
                <span className="tabular-nums">
                  {capturingPttKey
                    ? t('voice.pttPressKey')
                    : formatKeyCode(voiceState.pttKeybind)}
                </span>
              </KadrButton>
            </div>
            <button
              type="button"
              disabled={!voiceState.joined}
              onPointerDown={() => handlePttPress(true)}
              onPointerUp={() => handlePttPress(false)}
              onPointerLeave={() => voiceState.pttPressed && handlePttPress(false)}
              onPointerCancel={() => handlePttPress(false)}
              aria-label={t('a11y.pttButton')}
              className={`w-full h-9 rounded-md border text-xs font-medium select-none touch-none kadr-transition-fast cursor-pointer disabled:opacity-45 ${
                voiceState.pttPressed
                  ? 'bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] border-transparent'
                  : 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)] border-[var(--kadr-border-strong)]'
              }`}
            >
              {voiceState.pttPressed ? t('voice.pttHolding') : t('voice.pttHoldToTalk')}
            </button>
          </div>
        )}

        {/* Smart Auto-Ducking */}
        <div className="pt-2 border-t border-[var(--kadr-border-hairline)] space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex-1 min-w-0">
              <KadrSwitch
                checked={voiceState.ducking.enabled}
                onChange={(enabled) => {
                  voiceEngine.setAutoDuckingPrefs({ enabled });
                  updateAutoDucking({ enabled });
                }}
                label={t('voice.duckingTitle')}
              />
            </div>
            {voiceState.ducking.enabled && voiceState.currentDuckMultiplier < 0.98 ? (
              <span className="tabular-nums text-[10px] px-1.5 py-0.5 rounded bg-[var(--kadr-accent-subtle)] text-[var(--kadr-text-primary)] shrink-0">
                {Math.round(voiceState.currentDuckMultiplier * 100)}%
              </span>
            ) : null}
          </div>

          {voiceState.ducking.enabled ? (
            <KadrSlider
              label={t('voice.duckingFloor')}
              min={10}
              max={90}
              step={5}
              value={Math.round(voiceState.ducking.duckFloor * 100)}
              valueDisplay={`${Math.round(voiceState.ducking.duckFloor * 100)}%`}
              onChange={(pct) => {
                const floor = pct / 100;
                voiceEngine.setAutoDuckingPrefs({ duckFloor: floor });
                updateAutoDucking({ duckFloor: floor });
              }}
            />
          ) : null}
        </div>

        {/* Audio Processing Toggles (EC / NS / AGC / Opus DTX) */}
        <div className="pt-2 border-t border-[var(--kadr-border-hairline)] space-y-0.5">
          <div className="text-[11px] font-medium text-[var(--kadr-text-secondary)] mb-1">
            {t('voice.audioProcessing')}
          </div>
          <KadrSwitch
            checked={voiceState.processing.echoCancellation}
            onChange={(echoCancellation) => {
              void voiceEngine.setAudioProcessing({ echoCancellation });
              updateVoiceProcessing({ echoCancellation });
            }}
            label={t('voice.echoCancellation')}
          />
          <KadrSwitch
            checked={voiceState.processing.noiseSuppression}
            onChange={(noiseSuppression) => {
              void voiceEngine.setAudioProcessing({ noiseSuppression });
              updateVoiceProcessing({ noiseSuppression });
            }}
            label={t('voice.noiseSuppression')}
          />
          <KadrSwitch
            checked={voiceState.processing.autoGainControl}
            onChange={(autoGainControl) => {
              void voiceEngine.setAudioProcessing({ autoGainControl });
              updateVoiceProcessing({ autoGainControl });
            }}
            label={t('voice.autoGainControl')}
          />
          <KadrSwitch
            checked={voiceState.processing.opusDtxLowBandwidth}
            onChange={(opusDtxLowBandwidth) => {
              void voiceEngine.setAudioProcessing({ opusDtxLowBandwidth });
              updateVoiceProcessing({ opusDtxLowBandwidth });
            }}
            label={t('voice.opusDtx')}
            description={t('voice.opusDtxDesc')}
          />
        </div>
      </section>

      {/* Knock-to-Join Approvals Queue (Host / Co-Host only) */}
      {isPrivileged && pendingKnocks.length > 0 ? (
        <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-accent-border)] p-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-[var(--kadr-text-primary)]">
              {t('people.knockQueueTitle')}
            </h3>
            <span className="tabular-nums text-[11px] text-[var(--kadr-accent)]">
              {formatCount(pendingKnocks.length, 'knock')}
            </span>
          </div>
          <ul className="space-y-1.5">
            {pendingKnocks.map((knock) => (
              <li
                key={knock.peerId}
                className="flex items-center justify-between gap-2 rounded-md bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] px-2.5 py-1.5"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <KadrAvatar name={knock.displayName} hue={knock.avatarHue} size="xs" />
                  <span className="text-xs font-medium text-[var(--kadr-text-primary)] truncate">
                    {knock.displayName}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <KadrButton
                    size="xs"
                    variant="primary"
                    onClick={() =>
                      void session.dispatchAction({
                        type: 'approveKnock',
                        targetPeerId: knock.peerId,
                        approved: true,
                      })
                    }
                  >
                    <CheckIcon size={12} />
                    <span>{t('people.approve')}</span>
                  </KadrButton>
                  <KadrButton
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      void session.dispatchAction({
                        type: 'approveKnock',
                        targetPeerId: knock.peerId,
                        approved: false,
                      })
                    }
                  >
                    <CloseIcon size={12} />
                  </KadrButton>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {/* Participants & Independent Per-Peer 0%-200% Mixer */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--kadr-text-secondary)]">
            {t('voice.mixerTitle')}
          </h3>
          <span className="tabular-nums text-[11px] text-[var(--kadr-text-muted)]">
            {formatCount(participants.length, 'participant')}
          </span>
        </div>

        <ul className="space-y-2">
          {participants.map((peer) => {
            const isSelf = peer.peerId === viewModel.localPeerId;
            const voiceChannel = voiceState.peers[peer.peerId];
            const speaking = isSelf
              ? voiceState.isLocalSpeaking
              : Boolean(voiceChannel?.isSpeaking || peer.isSpeaking);
            const peerGain = voiceChannel?.gain ?? 1;
            const peerLocalMuted = voiceChannel?.locallyMuted ?? false;

            const roleLabel =
              peer.role === 'host'
                ? t('people.roleHost')
                : peer.role === 'co-host'
                  ? t('people.roleCoHost')
                  : t('people.roleViewer');

            return (
              <li
                key={peer.peerId}
                className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <KadrAvatar
                      name={peer.displayName}
                      hue={peer.avatarHue}
                      avatarUrl={peer.avatarUrl}
                      size="sm"
                      speaking={speaking}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-medium text-[var(--kadr-text-primary)] truncate">
                          {peer.displayName}
                        </span>
                        {isSelf ? (
                          <span className="text-[10px] text-[var(--kadr-text-muted)] shrink-0">
                            ({t('people.localPeerBadge')})
                          </span>
                        ) : null}
                        {peer.isVerifiedTelegram ? (
                          <span title={t('people.verifiedTelegram')} className="shrink-0">
                            <ShieldCheckIcon
                              size={12}
                              className="text-[var(--kadr-status-info)]"
                            />
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5 text-[10px] text-[var(--kadr-text-muted)] flex-wrap">
                        <span>{roleLabel}</span>
                        {peer.isBuffering ? (
                          <span className="text-[var(--kadr-status-warn)]">
                            · {t('people.bufferingBadge')}
                          </span>
                        ) : null}
                        {typeof peer.driftMs === 'number' && !isSelf ? (
                          <span className="tabular-nums">
                            · {peer.driftMs >= 0 ? `+${Math.round(peer.driftMs)}` : Math.round(peer.driftMs)} ms
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Voice Status Indicator */}
                  <div className="flex items-center gap-1 shrink-0">
                    {peer.isInVoice || voiceChannel?.isInVoice ? (
                      peer.isVoiceMuted || voiceChannel?.remoteMuted ? (
                        <MicOffIcon size={13} className="text-[var(--kadr-text-muted)]" />
                      ) : (
                        <MicIcon
                          size={13}
                          className={
                            speaking
                              ? 'text-[var(--kadr-voice-ring)]'
                              : 'text-[var(--kadr-text-secondary)]'
                          }
                        />
                      )
                    ) : null}
                  </div>
                </div>

                {/* Independent 0%-200% Local Peer Mixer */}
                {!isSelf && (peer.isInVoice || voiceChannel?.isInVoice) ? (
                  <div className="flex items-center gap-2 pt-1 border-t border-[var(--kadr-border-hairline)]">
                    <button
                      type="button"
                      onClick={() =>
                        voiceEngine.setPeerLocallyMuted(peer.peerId, !peerLocalMuted)
                      }
                      title={
                        peerLocalMuted
                          ? t('voice.unmutePeerLocal')
                          : t('voice.mutePeerLocal')
                      }
                      className="p-1 rounded text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] cursor-pointer shrink-0"
                    >
                      {peerLocalMuted ? <VolumeMuteIcon size={13} /> : <VolumeIcon size={13} />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      step={5}
                      aria-label={t('voice.peerGain')}
                      value={peerLocalMuted ? 0 : Math.round(peerGain * 100)}
                      onChange={(e) => {
                        const pct = Number(e.target.value);
                        if (peerLocalMuted && pct > 0) {
                          voiceEngine.setPeerLocallyMuted(peer.peerId, false);
                        }
                        voiceEngine.setPeerGain(peer.peerId, pct / 100);
                      }}
                      className="kadr-range flex-1"
                    />
                    <span className="tabular-nums text-[10px] text-[var(--kadr-text-muted)] w-8 text-right shrink-0">
                      {peerLocalMuted ? '0%' : `${Math.round(peerGain * 100)}%`}
                    </span>
                  </div>
                ) : null}

                {/* Host / Co-Host Moderation Actions */}
                {canModerate(peer) ? (
                  <div className="flex items-center gap-1 flex-wrap pt-1 border-t border-[var(--kadr-border-hairline)]">
                    {isHost && peer.role !== 'host' ? (
                      <KadrButton
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void session.dispatchAction({
                            type: 'setParticipantRole',
                            targetPeerId: peer.peerId,
                            role: peer.role === 'co-host' ? 'viewer' : 'co-host',
                          })
                        }
                      >
                        {peer.role === 'co-host'
                          ? t('people.demoteViewer')
                          : t('people.promoteCoHost')}
                      </KadrButton>
                    ) : null}
                    <KadrButton
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        void session.dispatchAction({
                          type: 'kickPeer',
                          targetPeerId: peer.peerId,
                        })
                      }
                    >
                      {t('people.kick')}
                    </KadrButton>
                    <KadrButton
                      size="xs"
                      variant="danger"
                      onClick={() =>
                        void session.dispatchAction({
                          type: 'banPeer',
                          targetPeerId: peer.peerId,
                        })
                      }
                    >
                      {t('people.ban')}
                    </KadrButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Banned Peers List (Host / Co-Host) */}
      {isPrivileged && bans.length > 0 ? (
        <section className="space-y-1.5 pt-2 border-t border-[var(--kadr-border-hairline)]">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--kadr-text-secondary)]">
            {t('people.banListTitle')}
          </h3>
          <ul className="space-y-1.5">
            {bans.map((ban) => (
              <li
                key={ban.peerId}
                className="flex items-center justify-between gap-2 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] px-2.5 py-1.5 text-xs"
              >
                <span className="truncate text-[var(--kadr-text-secondary)]">
                  {ban.displayName}
                </span>
                <KadrButton
                  size="xs"
                  variant="secondary"
                  onClick={() =>
                    void session.dispatchAction({
                      type: 'unbanPeer',
                      targetPeerId: ban.peerId,
                    })
                  }
                >
                  {t('people.unban')}
                </KadrButton>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
