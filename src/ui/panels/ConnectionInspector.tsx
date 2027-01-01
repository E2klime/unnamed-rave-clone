import { useEffect } from 'react';
import { useI18n } from '../../i18n';
import type { ProviderTelemetry } from '../../providers/types';
import type { RoomSessionController, RoomSessionViewModel } from '../../sync/types';
import type { ConnectionRoute, RelayHealth } from '../../transport/types';
import { KadrButton } from '../components/Primitives';
import { ActivityIcon, CloseIcon, RefreshIcon } from '../icons';

export interface ConnectionInspectorProps {
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly playerTelemetry: ProviderTelemetry | null;
  readonly onForceRelayFallback: (enabled: boolean) => void;
  readonly onRefreshTelemetry?: () => void | Promise<void>;
  /** When rendered as a slide-over drawer, provide onClose */
  readonly onClose?: () => void;
}

function formatMetric(value: number | null | undefined, unit: string, digits = 0): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)} ${unit}`;
}

function formatSignedDrift(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  return rounded >= 0 ? `+${rounded} ms` : `${rounded} ms`;
}

export function ConnectionInspector({
  session,
  viewModel,
  playerTelemetry,
  onForceRelayFallback,
  onRefreshTelemetry,
  onClose,
}: ConnectionInspectorProps) {
  const { t, formatCount } = useI18n();
  const { diagnostics, transportHealth, snapshot } = viewModel;

  // Poll real RTCPeerConnection.getStats() while inspector is mounted
  useEffect(() => {
    if (!onRefreshTelemetry) return;
    void onRefreshTelemetry();
    const id = window.setInterval(() => {
      void onRefreshTelemetry();
    }, 2500);
    return () => window.clearInterval(id);
  }, [onRefreshTelemetry]);

  const routeLabel = (route: ConnectionRoute): string => {
    switch (route) {
      case 'lan-host':
        return t('telemetry.routeLan');
      case 'direct-p2p':
        return t('telemetry.routeDirectP2P');
      case 'turn-relay':
        return t('telemetry.routeTurn');
      case 'neutral-relay':
        return t('telemetry.routeNeutralRelay');
      case 'ws-signaling':
        return t('telemetry.routeWsSignaling');
      default:
        return t('telemetry.routeDisconnected');
    }
  };

  const relayStatusText = (status: RelayHealth['status']): string => {
    switch (status) {
      case 'connected':
        return t('telemetry.relayStatusConnected');
      case 'connecting':
        return t('telemetry.relayStatusConnecting');
      case 'degraded':
        return t('telemetry.relayStatusDegraded');
      case 'disabled':
        return t('telemetry.relayStatusDisabled');
      default:
        return t('telemetry.relayStatusDisconnected');
    }
  };

  const relayStatusDot = (status: RelayHealth['status']): string => {
    switch (status) {
      case 'connected':
        return 'var(--kadr-status-ok)';
      case 'connecting':
      case 'degraded':
        return 'var(--kadr-status-warn)';
      case 'disabled':
        return 'var(--kadr-text-muted)';
      default:
        return 'var(--kadr-status-danger)';
    }
  };

  const pllTierLabel =
    diagnostics.activePllTier === 'deadzone'
      ? t('sync.tierDeadzone')
      : diagnostics.activePllTier === 'pll-nudge'
        ? t('sync.tierPll')
        : t('sync.tierHardSeek');

  const isLive = Boolean(snapshot?.playback.media?.isLive);
  const isPrivileged = viewModel.localRole === 'host' || viewModel.localRole === 'co-host';
  const alignLiveEnabled = Boolean(snapshot?.governance.alignLiveDelayToSlowest);

  return (
    <div className="flex flex-col h-full min-h-0 bg-[var(--kadr-bg-panel)] text-[var(--kadr-text-primary)]">
      {onClose ? (
        <div className="shrink-0 flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-[var(--kadr-border-hairline)]">
          <div className="flex items-center gap-2 min-w-0">
            <ActivityIcon size={15} className="text-[var(--kadr-accent)] shrink-0" />
            <h2 className="text-xs font-semibold truncate">{t('telemetry.title')}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('a11y.closeModal')}
            className="p-1 rounded text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] hover:bg-[var(--kadr-bg-elevated)] cursor-pointer"
          >
            <CloseIcon size={15} />
          </button>
        </div>
      ) : null}

      <div className="flex-1 min-h-0 overflow-y-auto kadr-scroll p-3 space-y-3.5">
        {/* Quick Actions: Force Re-sync + Relay Fallback + Anti-Spoiler Live Delay */}
        <div className="flex flex-wrap items-center gap-1.5">
          <KadrButton
            size="xs"
            variant="primary"
            onClick={() => void session.snapToHost()}
          >
            <RefreshIcon size={12} />
            <span>{t('telemetry.forceResync')}</span>
          </KadrButton>
          <KadrButton
            size="xs"
            variant={transportHealth.relayFallbackForced ? 'danger' : 'secondary'}
            onClick={() => onForceRelayFallback(!transportHealth.relayFallbackForced)}
          >
            {transportHealth.relayFallbackForced
              ? t('telemetry.disableRelayFallback')
              : t('telemetry.switchRelayFallback')}
          </KadrButton>
          {isLive && isPrivileged ? (
            <KadrButton
              size="xs"
              variant="secondary"
              active={alignLiveEnabled}
              onClick={() =>
                void session.dispatchAction({
                  type: 'setGovernance',
                  patch: { alignLiveDelayToSlowest: !alignLiveEnabled },
                })
              }
              title={t('hud.alignLiveDelayDesc')}
            >
              {t('hud.alignLiveDelay')}
            </KadrButton>
          ) : null}
        </div>

        {/* Summary Badges: Topology / Mode / Route */}
        <div className="grid grid-cols-2 gap-1.5">
          <div className="rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2">
            <div className="text-[10px] text-[var(--kadr-text-muted)]">
              {t('telemetry.topologyLabel')}
            </div>
            <div className="text-xs font-medium mt-0.5">
              {transportHealth.topology === 'mesh'
                ? t('telemetry.topologyMesh')
                : t('telemetry.topologyStar')}
            </div>
          </div>
          <div className="rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2">
            <div className="text-[10px] text-[var(--kadr-text-muted)]">
              {t('telemetry.routeLabel')}
            </div>
            <div className="text-xs font-medium mt-0.5">
              {routeLabel(transportHealth.selfRoute)}
            </div>
          </div>
          <div className="rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2">
            <div className="text-[10px] text-[var(--kadr-text-muted)]">
              {t('telemetry.primaryTransport')}
            </div>
            <div className="tabular-nums text-xs font-medium mt-0.5">
              {transportHealth.activePrimaryTransport}
            </div>
          </div>
          <div className="rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2">
            <div className="text-[10px] text-[var(--kadr-text-muted)]">
              {t('options.signalingModeLabel')}
            </div>
            <div className="text-xs font-medium mt-0.5">
              {transportHealth.isServerlessOnly
                ? t('telemetry.serverlessMode')
                : t('telemetry.hybridMode')}
            </div>
          </div>
        </div>

        {/* Real Local Sync & Video Player Telemetry */}
        <section className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[var(--kadr-text-secondary)]">
              {playerTelemetry?.sourceLabel || t('telemetry.title')}
            </span>
            <span className="tabular-nums text-[10px] px-1.5 py-0.5 rounded bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-secondary)]">
              {pllTierLabel} · {diagnostics.appliedPlaybackRate.toFixed(2)}x
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            <div>
              <div className="text-[10px] text-[var(--kadr-text-muted)]">{t('telemetry.drift')}</div>
              <div className="tabular-nums font-medium">
                {formatSignedDrift(diagnostics.driftMs)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--kadr-text-muted)]">{t('sync.rttLabel')}</div>
              <div className="tabular-nums font-medium">
                {formatMetric(diagnostics.clockEstimate.rttMs, 'ms')}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--kadr-text-muted)]">{t('telemetry.jitter')}</div>
              <div className="tabular-nums font-medium">
                {formatMetric(diagnostics.clockEstimate.jitterMs, 'ms')}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--kadr-text-muted)]">
                {t('telemetry.bufferAhead')}
              </div>
              <div className="tabular-nums font-medium">
                {formatMetric(playerTelemetry?.bufferedAheadSeconds, 's', 1)}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--kadr-text-muted)]">
                {t('telemetry.resolutionFps')}
              </div>
              <div className="tabular-nums font-medium">
                {playerTelemetry?.resolution
                  ? `${playerTelemetry.resolution}${
                      playerTelemetry.fps ? ` @${playerTelemetry.fps}` : ''
                    }`
                  : '—'}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-[var(--kadr-text-muted)]">
                {t('telemetry.droppedFrames')}
              </div>
              <div className="tabular-nums font-medium">
                {typeof playerTelemetry?.droppedFrames === 'number'
                  ? `${playerTelemetry.droppedFrames}${
                      typeof playerTelemetry.totalFrames === 'number'
                        ? ` / ${playerTelemetry.totalFrames}`
                        : ''
                    }`
                  : '—'}
              </div>
            </div>
          </div>

          {playerTelemetry?.codecs || typeof playerTelemetry?.liveLatencySeconds === 'number' ? (
            <div className="pt-1.5 border-t border-[var(--kadr-border-hairline)] flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--kadr-text-muted)]">
              {playerTelemetry?.codecs ? (
                <span className="tabular-nums truncate">
                  {t('telemetry.codecs')}: {playerTelemetry.codecs}
                </span>
              ) : null}
              {typeof playerTelemetry?.liveLatencySeconds === 'number' ? (
                <span className="tabular-nums">
                  {t('hud.liveLatency')}: {playerTelemetry.liveLatencySeconds.toFixed(1)} s
                </span>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* Per-Peer Real RTCPeerConnection.getStats() Table */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--kadr-text-secondary)]">
              {t('telemetry.peersTitle')}
            </h3>
            <span className="tabular-nums text-[11px] text-[var(--kadr-text-muted)]">
              {formatCount(transportHealth.peers.length, 'peer')}
            </span>
          </div>

          {transportHealth.peers.length === 0 ? (
            <div className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-3 text-center text-xs text-[var(--kadr-text-muted)]">
              {t('telemetry.noPeersConnected')}
            </div>
          ) : (
            <div className="space-y-1.5">
              {transportHealth.peers.map((peer) => {
                const participant = snapshot?.participants.find((p) => p.peerId === peer.peerId);
                return (
                  <div
                    key={peer.peerId}
                    className="rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2.5 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium truncate">
                        {participant?.displayName || peer.displayName || peer.peerId.slice(0, 10)}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-secondary)] shrink-0">
                        {routeLabel(peer.route)} · {t('telemetry.iceState')}: {peer.iceConnectionState}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                      <div>
                        <span className="block text-[9px] text-[var(--kadr-text-muted)]">
                          {t('telemetry.rtt')}
                        </span>
                        <span className="tabular-nums">{formatMetric(peer.rttMs, 'ms')}</span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-[var(--kadr-text-muted)]">
                          {t('telemetry.jitter')}
                        </span>
                        <span className="tabular-nums">{formatMetric(peer.jitterMs, 'ms', 1)}</span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-[var(--kadr-text-muted)]">
                          {t('telemetry.packetLoss')}
                        </span>
                        <span className="tabular-nums">
                          {formatMetric(peer.packetLossPct, '%', 1)}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-[var(--kadr-text-muted)]">
                          {t('telemetry.bitrateSend')}
                        </span>
                        <span className="tabular-nums">
                          {formatMetric(peer.sendBitrateKbps, 'kbps')}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-[var(--kadr-text-muted)]">
                          {t('telemetry.bitrateRecv')}
                        </span>
                        <span className="tabular-nums">
                          {formatMetric(peer.recvBitrateKbps, 'kbps')}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[9px] text-[var(--kadr-text-muted)]">
                          {t('telemetry.drift')}
                        </span>
                        <span className="tabular-nums">
                          {formatSignedDrift(participant?.driftMs ?? peer.driftMs)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Transport Relays & Signaling List */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--kadr-text-secondary)]">
              {t('telemetry.relaysTitle')}
            </h3>
            <span className="tabular-nums text-[11px] text-[var(--kadr-text-muted)]">
              {formatCount(transportHealth.relays.length, 'relay')}
            </span>
          </div>

          <ul className="space-y-1">
            {transportHealth.relays.map((relay) => (
              <li
                key={`${relay.transportId}-${relay.url}`}
                className="flex items-center justify-between gap-2 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="h-1.5 w-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: relayStatusDot(relay.status) }}
                  />
                  <span className="tabular-nums truncate text-[var(--kadr-text-primary)]">
                    {relay.url}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {typeof relay.rttMs === 'number' ? (
                    <span className="tabular-nums text-[10px] text-[var(--kadr-text-secondary)]">
                      {Math.round(relay.rttMs)} ms
                    </span>
                  ) : null}
                  <span className="text-[10px] text-[var(--kadr-text-muted)]">
                    {relayStatusText(relay.status)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
