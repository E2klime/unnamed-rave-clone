import { useEffect, useState } from 'react';
import type { FullscreenChatPosition } from '../../app/preferences-store';
import type { ReactionEvent, RoomChatMessage } from '../../sync/types';
import { ReactionIcon } from '../icons';

const FLOATING_CHAT_TTL_MS = 5000;
const REACTION_TTL_MS = 2500;

export interface FloatingStageOverlaysProps {
  readonly messages: readonly RoomChatMessage[];
  readonly reactions: readonly ReactionEvent[];
  readonly showFloatingChat: boolean;
  readonly floatingChatPosition: FullscreenChatPosition;
  readonly floatingChatOpacity: number;
  readonly muteReactions: boolean;
}

const POSITION_CLASSES: Record<FullscreenChatPosition, string> = {
  'bottom-left': 'bottom-16 left-4 items-start',
  'bottom-right': 'bottom-16 right-4 items-end',
  'top-left': 'top-14 left-4 items-start',
  'top-right': 'top-14 right-4 items-end',
};

export function FloatingStageOverlays({
  messages,
  reactions,
  showFloatingChat,
  floatingChatPosition,
  floatingChatOpacity,
  muteReactions,
}: FloatingStageOverlaysProps) {
  const [now, setNow] = useState(() => Date.now());

  const hasRecentChat = showFloatingChat && messages.length > 0;
  const hasRecentReactions = !muteReactions && reactions.length > 0;

  useEffect(() => {
    if (!hasRecentChat && !hasRecentReactions) return;
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 350);
    return () => window.clearInterval(id);
  }, [hasRecentChat, hasRecentReactions]);

  const activeChatLines = showFloatingChat
    ? messages
        .filter((msg) => !msg.isSystem && now - msg.sentAtMs < FLOATING_CHAT_TTL_MS)
        .slice(-4)
    : [];

  const activeReactions = muteReactions
    ? []
    : reactions.filter((r) => now - r.sentAtMs < REACTION_TTL_MS).slice(0, 10);

  return (
    <>
      {/* Zen / Fullscreen minimal floating chat lines (zero heavy card boxes) */}
      {activeChatLines.length > 0 ? (
        <div
          aria-live="polite"
          className={`pointer-events-none absolute z-20 flex flex-col gap-1 max-w-[min(78%,360px)] ${POSITION_CLASSES[floatingChatPosition]}`}
          style={{ opacity: floatingChatOpacity }}
        >
          {activeChatLines.map((msg) => {
            const age = now - msg.sentAtMs;
            const fading = age > FLOATING_CHAT_TTL_MS - 800;
            return (
              <div
                key={msg.id}
                className={`kadr-zen-chat-line text-[13px] leading-snug text-white kadr-transition ${
                  fading ? 'opacity-0' : 'opacity-100'
                }`}
              >
                <span
                  className="font-semibold mr-1.5"
                  style={{ color: `oklch(0.82 0.12 ${msg.senderHue})` }}
                >
                  {msg.senderName}
                </span>
                <span className="break-words">
                  {msg.text.replace(/\|\|([^|]+)\|\|/g, '••••')}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Floating custom vector reactions along right edge */}
      {activeReactions.length > 0 ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-16 right-4 z-20 flex flex-col-reverse items-end gap-1"
        >
          {activeReactions.map((r, idx) => (
            <div
              key={r.id}
              className="kadr-reaction-float inline-flex items-center gap-1.5 rounded-full bg-black/65 border border-white/15 px-2.5 py-1 text-white"
              style={{
                marginRight: `${(idx % 3) * 14}px`,
              }}
            >
              <ReactionIcon
                kind={r.kind}
                size={15}
                className="text-[var(--kadr-accent)]"
              />
              <span className="text-[10px] font-medium text-white/85 max-w-[80px] truncate">
                {r.senderName}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
