import { useEffect, useRef } from 'react';
import { useI18n } from '../../i18n';
import type { StreamChatMessage } from '../../transport/types';

export interface TwitchStreamChatProps {
  readonly channel: string;
  readonly messages: readonly StreamChatMessage[];
  readonly status: 'idle' | 'connecting' | 'connected' | 'disconnected';
  readonly density: 'comfortable' | 'compact';
}

export function TwitchStreamChat({
  channel,
  messages,
  status,
  density,
}: TwitchStreamChatProps) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedToBottomRef = useRef(true);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !pinnedToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const statusColor =
    status === 'connected'
      ? 'var(--kadr-status-ok)'
      : status === 'connecting'
        ? 'var(--kadr-status-warn)'
        : 'var(--kadr-text-muted)';

  const statusText =
    status === 'connected'
      ? t('chat.streamChatConnected')
      : status === 'connecting'
        ? t('chat.streamChatConnecting')
        : t('chat.streamChatDisconnected');

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-canvas)] text-[11px]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="h-1.5 w-1.5 rounded-full shrink-0"
            style={{ backgroundColor: statusColor }}
          />
          <span className="font-medium text-[var(--kadr-text-primary)] truncate">
            #{channel}
          </span>
        </div>
        <span className="text-[10px] text-[var(--kadr-text-muted)] shrink-0">{statusText}</span>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinnedToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className={`flex-1 min-h-0 overflow-y-auto kadr-scroll px-3 py-2 ${
          density === 'compact' ? 'space-y-1' : 'space-y-2'
        }`}
      >
        {messages.length === 0 ? (
          <div className="h-full flex items-center justify-center text-center text-xs text-[var(--kadr-text-muted)] px-4">
            {t('chat.streamChatEmpty')}
          </div>
        ) : (
          messages.map((msg) => (
            <div key={msg.id} className="text-xs leading-snug break-words">
              {msg.badges.length > 0 ? (
                <span className="inline-flex items-center gap-1 mr-1 align-middle">
                  {msg.badges.slice(0, 2).map((badge) => (
                    <span
                      key={badge}
                      className="text-[9px] uppercase font-semibold px-1 py-0.5 rounded bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-secondary)]"
                    >
                      {badge.slice(0, 3)}
                    </span>
                  ))}
                </span>
              ) : null}
              <span
                className="font-semibold mr-1.5"
                style={{ color: msg.authorColor || 'var(--kadr-text-primary)' }}
              >
                {msg.author}
              </span>
              <span className="text-[var(--kadr-text-primary)]">{msg.text}</span>
            </div>
          ))
        )}
      </div>

      <div className="shrink-0 px-3 py-2 border-t border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-canvas)] text-[11px] text-[var(--kadr-text-muted)] text-center">
        {t('chat.streamChatReadOnly')}
      </div>
    </div>
  );
}
