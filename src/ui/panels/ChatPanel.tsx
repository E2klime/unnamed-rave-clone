import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { usePreferencesStore } from '../../app/preferences-store';
import { useI18n } from '../../i18n';
import type { PlatformBridge } from '../../platform/types';
import { parseTimecode } from '../../providers/shared/timecode';
import type {
  ReactionKind,
  RoomChatMessage,
  RoomSessionController,
  RoomSessionViewModel,
} from '../../sync/types';
import { KadrSegmented } from '../components/Primitives';
import { ReactionIcon, SendIcon, VolumeMuteIcon, VolumeIcon } from '../icons';
import { TwitchStreamChat } from './TwitchStreamChat';

export interface ChatPanelProps {
  readonly bridge: PlatformBridge;
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly streamChatStatus?: 'idle' | 'connecting' | 'connected' | 'disconnected';
  readonly compactMobile?: boolean;
}

const REACTIONS: readonly { readonly kind: ReactionKind; readonly labelKey: string }[] = [
  { kind: 'applause', labelKey: 'chat.reactionApplause' },
  { kind: 'laugh', labelKey: 'chat.reactionLaugh' },
  { kind: 'shock', labelKey: 'chat.reactionShock' },
  { kind: 'fire', labelKey: 'chat.reactionFire' },
  { kind: 'heart', labelKey: 'chat.reactionHeart' },
];

const TIMECODE_REGEX = /\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g;

function SpoilerSpan({ text }: { readonly text: string }) {
  const { t } = useI18n();
  const [revealed, setRevealed] = useState(false);

  return (
    <button
      type="button"
      onClick={() => setRevealed((v) => !v)}
      title={t('chat.spoilerReveal')}
      className={`inline rounded px-1 py-0.5 text-left kadr-transition-fast cursor-pointer ${
        revealed
          ? 'bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)]'
          : 'bg-[var(--kadr-bg-elevated)] text-transparent select-none blur-[4px] hover:blur-[2px]'
      }`}
    >
      {text}
    </button>
  );
}

function renderTextWithTimecodes(
  text: string,
  canSeek: boolean,
  onSeek: (seconds: number) => void
): ReactNode[] {
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  TIMECODE_REGEX.lastIndex = 0;

  while ((match = TIMECODE_REGEX.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[1];
    const seconds = parseTimecode(token);
    if (typeof seconds === 'number' && canSeek) {
      parts.push(
        <button
          key={`${match.index}-${token}`}
          type="button"
          onClick={() => onSeek(seconds)}
          className="tabular-nums text-[var(--kadr-accent)] hover:underline cursor-pointer font-medium"
        >
          {token}
        </button>
      );
    } else {
      parts.push(
        <span key={`${match.index}-${token}`} className="tabular-nums">
          {token}
        </span>
      );
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function FormattedMessageBody({
  text,
  canSeek,
  onSeek,
}: {
  readonly text: string;
  readonly canSeek: boolean;
  readonly onSeek: (seconds: number) => void;
}) {
  const segments = useMemo(() => text.split(/(\|\|[^|]+\|\|)/g), [text]);

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.startsWith('||') && seg.endsWith('||') && seg.length > 4) {
          return <SpoilerSpan key={idx} text={seg.slice(2, -2)} />;
        }
        return (
          <Fragment key={idx}>
            {renderTextWithTimecodes(seg, canSeek, onSeek)}
          </Fragment>
        );
      })}
    </>
  );
}

function formatMessageTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function ChatPanel({
  bridge,
  session,
  viewModel,
  streamChatStatus = 'idle',
  compactMobile = false,
}: ChatPanelProps) {
  const { t } = useI18n();
  const chatDensity = usePreferencesStore((s) => s.chatDensity);
  const muteFloatingReactions = usePreferencesStore((s) => s.muteFloatingReactions);
  const updatePreferences = usePreferencesStore((s) => s.updatePreferences);

  const [chatTab, setChatTab] = useState<'room' | 'stream'>('room');
  const [draft, setDraft] = useState('');
  const [lastSentAt, setLastSentAt] = useState(0);
  const [lastReactionAt, setLastReactionAt] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedBottomRef = useRef(true);

  const snapshot = viewModel.snapshot;
  const messages = snapshot?.recentChat ?? [];
  const governance = snapshot?.governance;
  const currentMedia = snapshot?.playback.media;
  const twitchChannel =
    currentMedia?.providerId === 'twitch' && currentMedia.channelName
      ? currentMedia.channelName
      : null;

  const canSeek =
    (viewModel.localRole === 'host' ||
      viewModel.localRole === 'co-host' ||
      Boolean(governance?.viewersCanControlPlayback)) &&
    !currentMedia?.isLive;

  const slowModeSeconds = governance?.slowModeSeconds ?? 0;
  const reactionCooldownMs = governance?.reactionCooldownMs ?? 1500;
  const isPrivileged = viewModel.localRole === 'host' || viewModel.localRole === 'co-host';

  const slowModeRemainingSec =
    !isPrivileged && slowModeSeconds > 0
      ? Math.max(0, Math.ceil((lastSentAt + slowModeSeconds * 1000 - nowMs) / 1000))
      : 0;

  const reactionCoolingDown =
    !isPrivileged && reactionCooldownMs > 0 && nowMs - lastReactionAt < reactionCooldownMs;

  useEffect(() => {
    if (slowModeRemainingSec <= 0 && !reactionCoolingDown) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [slowModeRemainingSec, reactionCoolingDown]);

  useEffect(() => {
    if (!twitchChannel && chatTab === 'stream') {
      setChatTab('room');
    }
  }, [twitchChannel, chatTab]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pinnedBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, chatTab]);

  const handleSend = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || slowModeRemainingSec > 0) return;
    setDraft('');
    const ts = Date.now();
    setLastSentAt(ts);
    setNowMs(ts);
    await session.sendChatMessage(cleaned);
  };

  const handleReaction = (kind: ReactionKind) => {
    if (reactionCoolingDown) return;
    bridge.triggerHaptic('selection');
    const ts = Date.now();
    setLastReactionAt(ts);
    setNowMs(ts);
    void session.sendReaction(kind);
  };

  const transportLabel = (tr: RoomChatMessage['transport']): string => {
    switch (tr) {
      case 'webrtc-dc':
        return t('chat.transportP2P');
      case 'nostr-e2ee':
        return t('chat.transportNostr');
      case 'matrix-optional':
        return t('chat.transportMatrix');
      default:
        return t('chat.transportLocal');
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Sub-tab switcher when Twitch stream chat is available */}
      {twitchChannel ? (
        <div className="shrink-0 px-2.5 py-1.5 border-b border-[var(--kadr-border-hairline)]">
          <KadrSegmented
            size="xs"
            className="w-full"
            value={chatTab}
            onChange={setChatTab}
            options={[
              { value: 'room', label: t('chat.roomChatTab') },
              {
                value: 'stream',
                label: t('chat.streamChatTab'),
                badge:
                  viewModel.streamChat.length > 0 ? viewModel.streamChat.length : undefined,
              },
            ]}
          />
        </div>
      ) : null}

      {chatTab === 'stream' && twitchChannel ? (
        <TwitchStreamChat
          channel={twitchChannel}
          messages={viewModel.streamChat}
          status={streamChatStatus}
          density={chatDensity}
        />
      ) : (
        <>
          {/* Scrollable Room Chat Messages */}
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              pinnedBottomRef.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            }}
            className={`flex-1 min-h-0 overflow-y-auto kadr-scroll px-3 py-2.5 ${
              chatDensity === 'compact' ? 'space-y-1.5' : 'space-y-2.5'
            }`}
          >
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 gap-1">
                <span className="text-xs text-[var(--kadr-text-secondary)]">
                  {t('chat.empty')}
                </span>
                <span className="text-[11px] text-[var(--kadr-text-muted)]">
                  {t('chat.spoilerHint')}
                </span>
              </div>
            ) : (
              messages.map((msg) => {
                if (msg.isSystem) {
                  return (
                    <div
                      key={msg.id}
                      className="text-[11px] text-[var(--kadr-text-muted)] py-0.5 text-center"
                    >
                      {msg.text}
                    </div>
                  );
                }

                return (
                  <div
                    key={msg.id}
                    className={`group rounded-md ${
                      chatDensity === 'compact' ? 'py-0.5' : 'py-1'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex items-baseline gap-1.5 min-w-0">
                        <span
                          className="text-xs font-semibold truncate"
                          style={{ color: `oklch(0.76 0.12 ${msg.senderHue})` }}
                        >
                          {msg.senderName}
                        </span>
                        {msg.senderRole !== 'viewer' ? (
                          <span className="text-[9px] uppercase tracking-wide px-1 py-0.2 rounded bg-[var(--kadr-bg-elevated)] border border-[var(--kadr-border-hairline)] text-[var(--kadr-text-secondary)] shrink-0">
                            {msg.senderRole === 'host' ? t('common.host') : t('common.coHost')}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[9px] uppercase text-[var(--kadr-text-muted)] opacity-0 group-hover:opacity-100 kadr-transition-fast">
                          {transportLabel(msg.transport)}
                        </span>
                        <span className="tabular-nums text-[10px] text-[var(--kadr-text-muted)]">
                          {formatMessageTime(msg.sentAtMs)}
                        </span>
                      </div>
                    </div>
                    <div className="text-[13px] text-[var(--kadr-text-primary)] leading-snug break-words mt-0.5">
                      <FormattedMessageBody
                        text={msg.text}
                        canSeek={canSeek}
                        onSeek={(sec) =>
                          void session.dispatchAction({ type: 'seek', positionSeconds: sec })
                        }
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Sticky Composer & Compact 5-Reaction Vector Bar */}
          <div
            className={`shrink-0 border-t border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-panel)] ${
              compactMobile ? 'px-2.5 py-1.5 space-y-1.5' : 'px-3 py-2 space-y-2'
            }`}
          >
            {/* 5 Custom Vector Reactions + 1-switch Mute Floating Reactions */}
            <div className="flex items-center justify-between gap-1">
              <div
                role="group"
                aria-label={t('chat.reactionsLabel')}
                className="flex items-center gap-1"
              >
                {REACTIONS.map((item) => (
                  <button
                    key={item.kind}
                    type="button"
                    disabled={reactionCoolingDown}
                    onClick={() => handleReaction(item.kind)}
                    title={t(item.labelKey)}
                    aria-label={t(item.labelKey)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-accent)] hover:border-[var(--kadr-accent-border)] disabled:opacity-45 kadr-transition-fast cursor-pointer"
                  >
                    <ReactionIcon kind={item.kind} size={14} />
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() =>
                  updatePreferences({ muteFloatingReactions: !muteFloatingReactions })
                }
                title={t('chat.muteReactions')}
                aria-pressed={muteFloatingReactions}
                className={`inline-flex items-center gap-1 h-7 px-2 rounded-md text-[10px] border kadr-transition-fast cursor-pointer ${
                  muteFloatingReactions
                    ? 'bg-[var(--kadr-bg-elevated)] border-[var(--kadr-border-strong)] text-[var(--kadr-text-primary)]'
                    : 'bg-transparent border-transparent text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-secondary)]'
                }`}
              >
                {muteFloatingReactions ? (
                  <VolumeMuteIcon size={12} />
                ) : (
                  <VolumeIcon size={12} />
                )}
                <span className="hidden sm:inline truncate max-w-[110px]">
                  {t('chat.muteReactions')}
                </span>
              </button>
            </div>

            {slowModeRemainingSec > 0 ? (
              <div className="tabular-nums text-[11px] text-[var(--kadr-status-warn)]">
                {t('chat.slowModeNotice', { seconds: slowModeRemainingSec })}
              </div>
            ) : null}

            <form onSubmit={(e) => void handleSend(e)} className="flex items-center gap-1.5">
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={t('chat.placeholder')}
                aria-label={t('a11y.chatInput')}
                maxLength={500}
                className="min-w-0 flex-1 h-9 px-2.5 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-[13px] text-[var(--kadr-text-primary)] placeholder:text-[var(--kadr-text-muted)] focus:outline-none focus:border-[var(--kadr-accent)]"
              />
              <button
                type="submit"
                disabled={!draft.trim() || slowModeRemainingSec > 0}
                aria-label={t('a11y.sendMessage')}
                title={t('chat.send')}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--kadr-accent)] text-[var(--kadr-accent-foreground)] hover:bg-[var(--kadr-accent-hover)] disabled:opacity-40 kadr-transition-fast cursor-pointer"
              >
                <SendIcon size={15} />
              </button>
            </form>
          </div>
        </>
      )}
    </div>
  );
}
