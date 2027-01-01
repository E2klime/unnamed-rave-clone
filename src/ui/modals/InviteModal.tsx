import { useMemo, useState } from 'react';
import { useI18n } from '../../i18n';
import { isValidStartAppParam, TMA_STARTAPP_MAX_BYTES } from '../../platform/deeplink';
import type {
  PlatformBridge,
  RoomInvitePayload,
  RoomShareLinks,
} from '../../platform/types';
import { KadrButton, KadrModal } from '../components/Primitives';
import { CheckIcon, CopyIcon, LockIcon, ShareIcon } from '../icons';

export interface InviteModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly bridge: PlatformBridge;
  readonly invite: RoomInvitePayload | null;
  readonly shareLinks: RoomShareLinks | null;
}

const textEncoder = new TextEncoder();

export function InviteModal({
  open,
  onClose,
  bridge,
  invite,
  shareLinks,
}: InviteModalProps) {
  const { t } = useI18n();
  const [copiedTarget, setCopiedTarget] = useState<'web' | 'tg' | null>(null);

  const startAppMetrics = useMemo(() => {
    const param = shareLinks?.startAppParam ?? '';
    const bytes = textEncoder.encode(param).byteLength;
    const valid = isValidStartAppParam(param);
    return { bytes, valid };
  }, [shareLinks?.startAppParam]);

  if (!invite || !shareLinks) {
    return null;
  }

  const handleCopy = async (kind: 'web' | 'tg', url: string) => {
    const ok = await bridge.copyText(url);
    if (ok) {
      bridge.triggerHaptic('light');
      setCopiedTarget(kind);
      window.setTimeout(() => setCopiedTarget(null), 2000);
    }
  };

  const handleNativeShare = async () => {
    bridge.triggerHaptic('medium');
    await bridge.shareInvite(invite, t('invite.title'));
  };

  return (
    <KadrModal
      open={open}
      onClose={onClose}
      title={t('invite.title')}
      subtitle={t('invite.subtitle')}
    >
      <div className="space-y-4">
        {/* Room ID header */}
        <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] px-3 py-2">
          <span className="text-xs text-[var(--kadr-text-secondary)]">
            {t('invite.roomIdLabel')}
          </span>
          <span className="tabular-nums text-xs font-semibold text-[var(--kadr-text-primary)]">
            {invite.roomId}
          </span>
        </div>

        {/* Web PWA Link (#k= fragment) */}
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-[var(--kadr-text-secondary)]">
            {t('invite.webLinkLabel')}
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              readOnly
              value={shareLinks.webUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="tabular-nums min-w-0 flex-1 h-9 px-2.5 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)]"
            />
            <KadrButton
              size="md"
              variant="secondary"
              onClick={() => void handleCopy('web', shareLinks.webUrl)}
            >
              {copiedTarget === 'web' ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
              <span>{copiedTarget === 'web' ? t('common.copied') : t('common.copy')}</span>
            </KadrButton>
          </div>
        </div>

        {/* Telegram Mini App Link (?startapp= with byte-size & charset badge) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label className="text-xs font-medium text-[var(--kadr-text-secondary)]">
              {t('invite.telegramLinkLabel')}
            </label>
            <span
              className="tabular-nums text-[10px] px-1.5 py-0.5 rounded border"
              style={{
                borderColor: startAppMetrics.valid
                  ? 'color-mix(in oklch, var(--kadr-status-ok) 40%, transparent)'
                  : 'color-mix(in oklch, var(--kadr-status-danger) 40%, transparent)',
                color: startAppMetrics.valid
                  ? 'var(--kadr-status-ok)'
                  : 'var(--kadr-status-danger)',
              }}
            >
              {startAppMetrics.bytes} / {TMA_STARTAPP_MAX_BYTES} B · [A-Za-z0-9_-]
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              readOnly
              value={shareLinks.telegramUrl}
              onFocus={(e) => e.currentTarget.select()}
              className="tabular-nums min-w-0 flex-1 h-9 px-2.5 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)]"
            />
            <KadrButton
              size="md"
              variant="secondary"
              onClick={() => void handleCopy('tg', shareLinks.telegramUrl)}
            >
              {copiedTarget === 'tg' ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
              <span>{copiedTarget === 'tg' ? t('common.copied') : t('common.copy')}</span>
            </KadrButton>
          </div>
        </div>

        {/* Native Telegram Share CTA */}
        <div className="flex items-center gap-2 pt-1">
          <KadrButton
            size="md"
            variant="primary"
            className="flex-1"
            onClick={() => void handleNativeShare()}
          >
            <ShareIcon size={14} />
            <span>
              {bridge.kind === 'telegram'
                ? t('invite.shareTelegram')
                : t('invite.shareNative')}
            </span>
          </KadrButton>
        </div>

        {/* E2EE Note */}
        <div className="flex items-start gap-2 rounded-lg bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] p-2.5 text-[11px] text-[var(--kadr-text-muted)] leading-snug">
          <LockIcon size={13} className="shrink-0 mt-0.5 text-[var(--kadr-text-secondary)]" />
          <span>{t('invite.e2eeNote')}</span>
        </div>
      </div>
    </KadrModal>
  );
}
