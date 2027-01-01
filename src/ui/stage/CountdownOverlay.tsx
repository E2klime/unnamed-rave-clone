import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import type { CountdownState, ParticipantState } from '../../sync/types';
import { KadrButton } from '../components/Primitives';

export interface CountdownOverlayProps {
  readonly countdown: CountdownState | null;
  readonly clockOffsetMs: number;
  readonly participants: readonly ParticipantState[];
  readonly canCancel: boolean;
  readonly onCancel: () => void;
}

function computeRemainingMs(
  countdown: CountdownState | null,
  clockOffsetMs: number
): number {
  if (!countdown?.active) return 0;
  const estimatedHostNow = Date.now() + clockOffsetMs;
  const targetHostTimeMs = countdown.startsAtHostTimeMs + countdown.durationSeconds * 1000;
  return targetHostTimeMs - estimatedHostNow;
}

export function CountdownOverlay({
  countdown,
  clockOffsetMs,
  participants,
  canCancel,
  onCancel,
}: CountdownOverlayProps) {
  const { t } = useI18n();
  const [tickState, setTickState] = useState<{
    readonly startsAtHostTimeMs: number | null;
    readonly remainingMs: number;
  }>(() => ({
    startsAtHostTimeMs: countdown?.active ? countdown.startsAtHostTimeMs : null,
    remainingMs: computeRemainingMs(countdown, clockOffsetMs),
  }));

  useEffect(() => {
    if (!countdown?.active) {
      setTickState({ startsAtHostTimeMs: null, remainingMs: 0 });
      return;
    }

    let rafId = 0;
    const tick = () => {
      const diff = computeRemainingMs(countdown, clockOffsetMs);
      setTickState({
        startsAtHostTimeMs: countdown.startsAtHostTimeMs,
        remainingMs: diff,
      });
      // Keep GO flash visible for 1.8s after zero
      if (diff > -1800) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    tick();

    return () => window.cancelAnimationFrame(rafId);
  }, [countdown, clockOffsetMs]);

  const remainingMs =
    countdown?.active && tickState.startsAtHostTimeMs === countdown.startsAtHostTimeMs
      ? tickState.remainingMs
      : computeRemainingMs(countdown, clockOffsetMs);

  if (!countdown?.active || remainingMs <= -1800) {
    return null;
  }

  const isGo = remainingMs <= 0;
  const secondsLeft = Math.max(1, Math.ceil(remainingMs / 1000));
  const tenths = Math.max(0, remainingMs / 1000).toFixed(1);
  const initiator = participants.find((p) => p.peerId === countdown.initiatedByPeerId);

  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/72 p-4">
      <div className="w-full max-w-xs rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-strong)] p-5 text-center space-y-3">
        <div className="text-[11px] font-medium uppercase tracking-widest text-[var(--kadr-text-secondary)]">
          {countdown.label || t('countdown.defaultLabel')}
        </div>

        <div
          className="tabular-nums font-bold leading-none select-none kadr-transition-fast"
          style={{
            fontSize: isGo ? '3.5rem' : '4.5rem',
            color: isGo ? 'var(--kadr-status-ok)' : 'var(--kadr-accent)',
          }}
        >
          {isGo ? t('countdown.go') : secondsLeft}
        </div>

        {!isGo ? (
          <div className="tabular-nums text-xs text-[var(--kadr-text-muted)]">{tenths}s</div>
        ) : null}

        <div className="text-[11px] text-[var(--kadr-text-secondary)]">
          {t('countdown.readyHint')}
        </div>

        {initiator ? (
          <div className="text-[10px] text-[var(--kadr-text-muted)]">
            {t('countdown.initiatedBy', { name: initiator.displayName })}
          </div>
        ) : null}

        {canCancel && !isGo ? (
          <div className="pt-1">
            <KadrButton size="xs" variant="secondary" onClick={onCancel}>
              {t('countdown.cancel')}
            </KadrButton>
          </div>
        ) : null}
      </div>
    </div>
  );
}
