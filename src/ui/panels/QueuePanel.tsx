import { useMemo, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useI18n } from '../../i18n';
import {
  serializeWatchHistoryToJson,
  serializeWatchHistoryToMarkdown,
  type StoredWatchHistoryEntry,
} from '../../platform/storage';
import type { PlatformBridge } from '../../platform/types';
import { getProviderById, resolveMediaInput } from '../../providers/registry';
import { formatTimecode, parseTimecode } from '../../providers/shared/timecode';
import { getCurrentTrackVoteSkipPeerIds } from '../../sync/state-machine';
import type {
  QueueItem,
  RoomSessionController,
  RoomSessionViewModel,
} from '../../sync/types';
import { PROVIDER_BRAND_TOKENS } from '../../theme/tokens';
import { KadrButton, KadrSegmented } from '../components/Primitives';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  FileVideoIcon,
  GripVerticalIcon,
  PlayIcon,
  PlusIcon,
  ProviderBrandIcon,
  SkipForwardIcon,
  TrashIcon,
} from '../icons';

export interface QueuePanelProps {
  readonly bridge: PlatformBridge;
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly onPickLocalFile?: (file: File) => void | Promise<void>;
}

function downloadTextFile(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined') return;
  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch {
    // Ignore restricted WebView download errors; clipboard copy also occurs.
  }
}

export function QueuePanel({
  bridge,
  session,
  viewModel,
  onPickLocalFile,
}: QueuePanelProps) {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'queue' | 'history'>('queue');
  const [urlInput, setUrlInput] = useState('');
  const [startTimeInput, setStartTimeInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  // Pointer-events drag-and-drop state
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const snapshot = viewModel.snapshot;
  const queue = snapshot?.queue ?? [];
  const history = snapshot?.history ?? [];
  const currentMedia = snapshot?.playback.media ?? null;
  const governance = snapshot?.governance;

  const isPrivileged = viewModel.localRole === 'host' || viewModel.localRole === 'co-host';
  const canAdd = isPrivileged || Boolean(governance?.viewersCanAddToQueue);
  const canReorder = isPrivileged;
  const canVoteSkip = Boolean(governance?.viewersCanVoteSkip);

  const resolvedPreview = useMemo(() => {
    const trimmed = urlInput.trim();
    if (!trimmed) return null;
    return resolveMediaInput(trimmed);
  }, [urlInput]);

  // Calculate active vote-to-skip progress for current track (stored on queue[0] or active id)
  const connectedCount = Math.max(
    1,
    (snapshot?.participants ?? []).filter((p) => p.isConnected).length
  );
  const requiredSkipVotes = Math.max(
    1,
    Math.ceil((connectedCount * (governance?.voteSkipThresholdPct ?? 51)) / 100)
  );
  const currentVotes = snapshot ? getCurrentTrackVoteSkipPeerIds(snapshot) : [];
  const hasVotedSkip = currentVotes.includes(viewModel.localPeerId);

  const handleAddMedia = async (playNext: boolean) => {
    setInputError(null);
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    const parsed = resolveMediaInput(trimmed);
    if (!parsed) {
      setInputError(t('launch.unsupportedLink'));
      return;
    }

    const customStart = parseTimecode(startTimeInput);
    let enriched = {
      ...parsed,
      startSeconds: customStart ?? parsed.startSeconds,
    };

    // Non-blocking oEmbed metadata enrichment if available
    const plugin = getProviderById(parsed.providerId);
    if (plugin?.fetchMetadata) {
      try {
        const meta = await plugin.fetchMetadata(parsed);
        enriched = {
          ...enriched,
          title: meta.title ?? enriched.title,
          thumbnailUrl: meta.thumbnailUrl ?? enriched.thumbnailUrl,
          durationSeconds: meta.durationSeconds ?? enriched.durationSeconds,
        };
      } catch {
        // Clean URL fallback on CORS or offline
      }
    }

    setUrlInput('');
    setStartTimeInput('');

    if (!currentMedia) {
      await session.dispatchAction({ type: 'loadMedia', media: enriched, autoplay: true });
    } else {
      await session.dispatchAction({ type: 'queueAdd', media: enriched, playNext });
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void handleAddMedia(false);
  };

  // Pointer-events drag reorder handlers (works smoothly on both touch and mouse)
  const handlePointerDragStart = (index: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!canReorder) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragIndex(index);
    setHoverIndex(index);
    bridge.triggerHaptic('selection');
  };

  const handlePointerDragMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (dragIndex === null || !listRef.current) return;
    const items = Array.from(listRef.current.querySelectorAll<HTMLLIElement>('[data-queue-idx]'));
    for (const el of items) {
      const rect = el.getBoundingClientRect();
      if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
        const idx = Number(el.dataset.queueIdx);
        if (Number.isFinite(idx) && idx !== hoverIndex) {
          setHoverIndex(idx);
        }
        break;
      }
    }
  };

  const handlePointerDragEnd = () => {
    if (dragIndex !== null && hoverIndex !== null && dragIndex !== hoverIndex) {
      void session.dispatchAction({
        type: 'queueReorder',
        fromIndex: dragIndex,
        toIndex: hoverIndex,
      });
      bridge.triggerHaptic('light');
    }
    setDragIndex(null);
    setHoverIndex(null);
  };

  const handleExportHistory = async (format: 'json' | 'md') => {
    const entries: StoredWatchHistoryEntry[] = history.map((h) => ({
      id: h.id,
      roomId: viewModel.roomId ?? 'room',
      media: h.media,
      playedAtMs: h.playedAtMs,
      addedByName: h.addedByName,
    }));

    const content =
      format === 'json'
        ? serializeWatchHistoryToJson(entries)
        : serializeWatchHistoryToMarkdown(entries);

    await bridge.copyText(content);
    downloadTextFile(
      `kadr-history-${viewModel.roomId ?? 'session'}.${format}`,
      content,
      format === 'json' ? 'application/json' : 'text/markdown'
    );
    setExportNotice(t('queue.historyExported'));
    window.setTimeout(() => setExportNotice(null), 2500);
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Segmented Switch: Queue | Watch History */}
      <div className="shrink-0 px-2.5 py-2 border-b border-[var(--kadr-border-hairline)]">
        <KadrSegmented
          size="xs"
          className="w-full"
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: 'queue', label: t('queue.title'), badge: queue.length },
            { value: 'history', label: t('queue.historyTitle'), badge: history.length },
          ]}
        />
      </div>

      {subTab === 'queue' ? (
        <>
          {/* Add URL / File Form */}
          {canAdd ? (
            <form
              onSubmit={handleSubmit}
              className="shrink-0 p-2.5 border-b border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-canvas)] space-y-1.5"
            >
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={urlInput}
                  onChange={(e) => {
                    setUrlInput(e.target.value);
                    setInputError(null);
                  }}
                  placeholder={t('queue.addPlaceholder')}
                  className="min-w-0 flex-1 h-8 px-2 rounded-md bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)] placeholder:text-[var(--kadr-text-muted)] focus:outline-none focus:border-[var(--kadr-accent)]"
                />
                <input
                  type="text"
                  value={startTimeInput}
                  onChange={(e) => setStartTimeInput(e.target.value)}
                  placeholder="00:00"
                  title={t('queue.startAt', { time: '00:00' })}
                  className="tabular-nums w-14 shrink-0 h-8 px-1.5 rounded-md bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] text-[11px] text-center text-[var(--kadr-text-primary)] placeholder:text-[var(--kadr-text-muted)] focus:outline-none focus:border-[var(--kadr-accent)]"
                />
              </div>

              <div className="flex items-center justify-between gap-1.5 flex-wrap">
                <div className="flex items-center gap-1.5 min-w-0">
                  {resolvedPreview ? (
                    <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-[var(--kadr-bg-elevated)] text-[var(--kadr-text-primary)]">
                      <ProviderBrandIcon providerId={resolvedPreview.providerId} size={11} />
                      <span>
                        {PROVIDER_BRAND_TOKENS[resolvedPreview.providerId]?.label ??
                          resolvedPreview.providerId}
                      </span>
                    </span>
                  ) : onPickLocalFile ? (
                    <>
                      <input
                        ref={fileRef}
                        type="file"
                        accept="video/*,audio/*,.mkv,.webm,.mp4"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void onPickLocalFile(f);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="inline-flex items-center gap-1 text-[11px] text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                      >
                        <FileVideoIcon size={12} />
                        <span>{t('launch.pickFile')}</span>
                      </button>
                    </>
                  ) : null}
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <KadrButton
                    size="xs"
                    variant="secondary"
                    disabled={!urlInput.trim()}
                    onClick={() => void handleAddMedia(true)}
                  >
                    {t('queue.playNext')}
                  </KadrButton>
                  <KadrButton
                    type="submit"
                    size="xs"
                    variant="primary"
                    disabled={!urlInput.trim()}
                  >
                    <PlusIcon size={12} />
                    <span>{t('common.add')}</span>
                  </KadrButton>
                </div>
              </div>

              {inputError ? (
                <div className="text-[11px] text-[var(--kadr-status-danger)]">{inputError}</div>
              ) : null}
            </form>
          ) : null}

          {/* Now Playing + Vote-to-Skip */}
          {currentMedia ? (
            <div className="shrink-0 px-3 py-2 border-b border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-panel)] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--kadr-accent)]">
                  {t('queue.nowPlaying')}
                </span>
                <div className="flex items-center gap-1.5">
                  {canVoteSkip ? (
                    <button
                      type="button"
                      onClick={() => {
                        bridge.triggerHaptic('selection');
                        void session.dispatchAction({
                          type: 'voteSkip',
                          itemId: 'current',
                        });
                      }}
                      className={`inline-flex items-center gap-1 h-6 px-2 rounded text-[11px] border kadr-transition-fast cursor-pointer ${
                        hasVotedSkip
                          ? 'bg-[var(--kadr-accent-subtle)] border-[var(--kadr-accent-border)] text-[var(--kadr-text-primary)]'
                          : 'bg-[var(--kadr-bg-elevated)] border-[var(--kadr-border-hairline)] text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)]'
                      }`}
                    >
                      <SkipForwardIcon size={11} />
                      <span>{hasVotedSkip ? t('queue.votedSkip') : t('queue.voteSkip')}</span>
                      <span className="tabular-nums opacity-80">
                        {currentVotes.length}/{requiredSkipVotes}
                      </span>
                    </button>
                  ) : null}
                  {isPrivileged && queue.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => void session.dispatchAction({ type: 'queueAdvance' })}
                      title={t('queue.playNext')}
                      className="inline-flex h-6 w-6 items-center justify-center rounded bg-[var(--kadr-bg-elevated)] border border-[var(--kadr-border-hairline)] text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                    >
                      <SkipForwardIcon size={12} />
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center gap-2 min-w-0">
                <ProviderBrandIcon providerId={currentMedia.providerId} size={14} />
                <span className="text-xs font-medium text-[var(--kadr-text-primary)] truncate">
                  {currentMedia.title || currentMedia.canonicalUrl}
                </span>
              </div>
            </div>
          ) : null}

          {/* Queue Items List */}
          <div className="flex-1 min-h-0 overflow-y-auto kadr-scroll p-2.5">
            {queue.length === 0 ? (
              <div className="h-full flex items-center justify-center text-center text-xs text-[var(--kadr-text-muted)] px-4">
                {t('queue.empty')}
              </div>
            ) : (
              <ul
                ref={listRef}
                aria-label={t('a11y.queueList')}
                className="space-y-1.5"
              >
                {queue.map((item, idx) => {
                  const isDragged = dragIndex === idx;
                  const isHoverTarget =
                    dragIndex !== null && hoverIndex === idx && dragIndex !== idx;
                  return (
                    <li
                      key={item.id}
                      data-queue-idx={idx}
                      className={`group flex items-center gap-2 rounded-lg px-2 py-2 border kadr-transition-fast ${
                        isDragged
                          ? 'opacity-65 bg-[var(--kadr-bg-elevated)] border-[var(--kadr-accent)]'
                          : isHoverTarget
                            ? 'bg-[var(--kadr-accent-subtle)] border-[var(--kadr-accent-border)]'
                            : 'bg-[var(--kadr-bg-canvas)] border-[var(--kadr-border-hairline)] hover:border-[var(--kadr-border-strong)]'
                      }`}
                    >
                      {canReorder ? (
                        <button
                          type="button"
                          title={t('queue.dragToReorder')}
                          onPointerDown={(e) => handlePointerDragStart(idx, e)}
                          onPointerMove={handlePointerDragMove}
                          onPointerUp={handlePointerDragEnd}
                          onPointerCancel={handlePointerDragEnd}
                          className="touch-none p-0.5 text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] cursor-grab active:cursor-grabbing shrink-0"
                        >
                          <GripVerticalIcon size={14} />
                        </button>
                      ) : (
                        <span className="tabular-nums text-[10px] text-[var(--kadr-text-muted)] w-4 text-center shrink-0">
                          {idx + 1}
                        </span>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <ProviderBrandIcon
                            providerId={item.media.providerId}
                            size={12}
                            className="shrink-0"
                          />
                          <span className="text-xs font-medium text-[var(--kadr-text-primary)] truncate">
                            {item.media.title || item.media.canonicalUrl}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[10px] text-[var(--kadr-text-muted)] mt-0.5">
                          <span className="truncate">
                            {t('queue.addedBy', { name: item.addedByName })}
                          </span>
                          {typeof item.media.startSeconds === 'number' &&
                          item.media.startSeconds > 0 ? (
                            <span className="tabular-nums shrink-0">
                              {t('queue.startAt', {
                                time: formatTimecode(item.media.startSeconds),
                              })}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      {/* Item Actions */}
                      <div className="flex items-center gap-0.5 shrink-0">
                        {isPrivileged ? (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void session.dispatchAction({
                                  type: 'queueAdvance',
                                  itemId: item.id,
                                })
                              }
                              title={t('queue.playNow')}
                              className="p-1 rounded text-[var(--kadr-text-secondary)] hover:text-[var(--kadr-accent)] cursor-pointer"
                            >
                              <PlayIcon size={12} />
                            </button>
                            {idx > 0 ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void session.dispatchAction({
                                    type: 'queueReorder',
                                    fromIndex: idx,
                                    toIndex: idx - 1,
                                  })
                                }
                                title={t('queue.moveUp')}
                                className="p-1 rounded text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                              >
                                <ChevronUpIcon size={12} />
                              </button>
                            ) : null}
                            {idx < queue.length - 1 ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void session.dispatchAction({
                                    type: 'queueReorder',
                                    fromIndex: idx,
                                    toIndex: idx + 1,
                                  })
                                }
                                title={t('queue.moveDown')}
                                className="p-1 rounded text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                              >
                                <ChevronDownIcon size={12} />
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() =>
                                void session.dispatchAction({
                                  type: 'queueRemove',
                                  itemId: item.id,
                                })
                              }
                              title={t('queue.remove')}
                              className="p-1 rounded text-[var(--kadr-text-muted)] hover:text-[var(--kadr-status-danger)] cursor-pointer"
                            >
                              <TrashIcon size={12} />
                            </button>
                          </>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      ) : (
        /* Watch History Sub-Tab */
        <div className="flex-1 min-h-0 flex flex-col">
          {history.length > 0 ? (
            <div className="shrink-0 flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--kadr-border-hairline)]">
              <span className="text-[11px] text-[var(--kadr-text-muted)]">
                {exportNotice || t('queue.exportHistory')}
              </span>
              <div className="flex items-center gap-1">
                <KadrButton
                  size="xs"
                  variant="secondary"
                  onClick={() => void handleExportHistory('json')}
                >
                  <DownloadIcon size={11} />
                  <span>JSON</span>
                </KadrButton>
                <KadrButton
                  size="xs"
                  variant="secondary"
                  onClick={() => void handleExportHistory('md')}
                >
                  <DownloadIcon size={11} />
                  <span>MD</span>
                </KadrButton>
              </div>
            </div>
          ) : null}

          <div className="flex-1 min-h-0 overflow-y-auto kadr-scroll p-2.5">
            {history.length === 0 ? (
              <div className="h-full flex items-center justify-center text-center text-xs text-[var(--kadr-text-muted)] px-4">
                {t('queue.historyEmpty')}
              </div>
            ) : (
              <ul className="space-y-1.5">
                {history.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <ProviderBrandIcon
                          providerId={entry.media.providerId}
                          size={12}
                          className="shrink-0"
                        />
                        <span className="text-xs font-medium text-[var(--kadr-text-primary)] truncate">
                          {entry.media.title || entry.media.canonicalUrl}
                        </span>
                      </div>
                      <div className="text-[10px] text-[var(--kadr-text-muted)] mt-0.5 truncate">
                        {t('queue.addedBy', { name: entry.addedByName })}
                      </div>
                    </div>
                    {canAdd ? (
                      <KadrButton
                        size="xs"
                        variant="ghost"
                        onClick={() =>
                          void session.dispatchAction({
                            type: 'queueAdd',
                            media: entry.media,
                            playNext: true,
                          })
                        }
                      >
                        <PlayIcon size={11} />
                        <span>{t('queue.replay')}</span>
                      </KadrButton>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
