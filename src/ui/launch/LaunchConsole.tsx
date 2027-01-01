import { useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { useI18n } from '../../i18n';
import { parseInviteLink } from '../../platform/deeplink';
import {
  defaultProviderRegistry,
  resolveMediaInput,
} from '../../providers/registry';
import { formatTimecode } from '../../providers/shared/timecode';
import type { ProviderId } from '../../providers/types';
import type { GovernancePreset } from '../../sync/types';
import { PROVIDER_BRAND_TOKENS, useTheme, type ThemeSurfaceMode } from '../../theme';
import { AccentPicker } from '../components/AccentPicker';
import { LocaleSwitch } from '../components/LocaleSwitch';
import { KadrAvatar, KadrButton, KadrSegmented } from '../components/Primitives';
import {
  CheckIcon,
  CloseIcon,
  EditIcon,
  FileVideoIcon,
  KadrMarkIcon,
  LinkIcon,
  ProviderBrandIcon,
  ScreenShareIcon,
  ShieldCheckIcon,
  TimerIcon,
  TrashIcon,
} from '../icons';
import type { LaunchConsoleProps } from '../types';

function formatRelativeTime(timestampMs: number, locale: 'en' | 'ru'): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (typeof Intl !== 'undefined' && typeof Intl.RelativeTimeFormat === 'function') {
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' });
    if (diffSec < 60) return rtf.format(-diffSec, 'second');
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return rtf.format(-diffMin, 'minute');
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return rtf.format(-diffHr, 'hour');
    const diffDay = Math.floor(diffHr / 24);
    return rtf.format(-diffDay, 'day');
  }
  const mins = Math.floor(diffSec / 60);
  return `${mins}m`;
}

export function LaunchConsole({
  identity,
  bridge,
  recentRooms,
  onUpdateDisplayName,
  onOpenRoom,
  onJoinInvite,
  onRemoveRecentRoom,
  onClearRecentRooms,
  errorBanner,
}: LaunchConsoleProps) {
  const { t, locale, formatCount } = useI18n();
  const { themeMode, setThemeMode, telegramThemeAvailable } = useTheme();

  const [mediaInput, setMediaInput] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localFileMode, setLocalFileMode] = useState<'hash-match' | 'webrtc-broadcast'>('hash-match');
  const [governancePreset, setGovernancePreset] = useState<GovernancePreset>('cinema');
  const [joinInput, setJoinInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [busy, setBusy] = useState(false);

  // Editable Ed25519 identity pill
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(identity.displayName);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const resolvedMedia = useMemo(() => {
    const trimmed = mediaInput.trim();
    if (!trimmed) return null;
    return resolveMediaInput(trimmed);
  }, [mediaInput]);

  const matchedProviderToken = resolvedMedia
    ? PROVIDER_BRAND_TOKENS[resolvedMedia.providerId]
    : null;

  const canDisplayCapture = bridge.supportsDisplayCapture();

  const surfaceOptions = useMemo(() => {
    const base: Array<{ value: ThemeSurfaceMode; label: string }> = [
      { value: 'cinema', label: t('theme.surface.cinema') },
      { value: 'daylight', label: t('theme.surface.daylight') },
    ];
    if (telegramThemeAvailable) {
      base.push({ value: 'telegram', label: t('theme.surface.telegram') });
    }
    return base;
  }, [t, telegramThemeAvailable]);

  const governanceOptions = useMemo(
    () => [
      {
        id: 'cinema' as const,
        title: t('options.presetCinema'),
        desc: t('options.presetCinemaDesc'),
      },
      {
        id: 'dj-queue' as const,
        title: t('options.presetDjQueue'),
        desc: t('options.presetDjQueueDesc'),
      },
      {
        id: 'open-party' as const,
        title: t('options.presetOpenParty'),
        desc: t('options.presetOpenPartyDesc'),
      },
    ],
    [t]
  );

  const handleSaveName = async () => {
    const cleaned = nameDraft.trim().slice(0, 32);
    if (cleaned && cleaned !== identity.displayName) {
      await onUpdateDisplayName(cleaned);
    } else {
      setNameDraft(identity.displayName);
    }
    setEditingName(false);
  };

  const handleOpenRoom = async (options?: {
    startTabCapture?: boolean;
    startCountdown?: boolean;
  }) => {
    if (busy) return;
    setInputError(null);

    const trimmed = mediaInput.trim();
    if (trimmed && !resolvedMedia && !selectedFile && !options?.startTabCapture) {
      setInputError(t('launch.unsupportedLink'));
      return;
    }

    setBusy(true);
    try {
      bridge.triggerHaptic('light');
      await onOpenRoom({
        initialMedia: selectedFile || options?.startTabCapture ? undefined : (resolvedMedia ?? undefined),
        localFile: selectedFile ?? undefined,
        localFileMode: selectedFile ? localFileMode : undefined,
        startTabCapture: options?.startTabCapture,
        startCountdown: options?.startCountdown,
        governancePreset,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleJoinSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setJoinError(null);
    const parsed = parseInviteLink(joinInput);
    if (!parsed) {
      setJoinError(t('errors.invalidInviteLink'));
      return;
    }
    setBusy(true);
    try {
      bridge.triggerHaptic('light');
      await onJoinInvite(parsed);
    } finally {
      setBusy(false);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDraggingFile) setIsDraggingFile(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      setSelectedFile(file);
      setMediaInput('');
      setInputError(null);
      return;
    }
    const text = e.dataTransfer.getData('text/plain') || e.dataTransfer.getData('text/uri-list');
    if (text) {
      setMediaInput(text.trim());
      setSelectedFile(null);
      setInputError(null);
    }
  };

  const enabledProviders = defaultProviderRegistry.getEnabled();

  return (
    <div className="h-full w-full flex flex-col bg-[var(--kadr-bg-canvas)] text-[var(--kadr-text-primary)] overflow-hidden kadr-safe-top kadr-safe-bottom">
      {/* Studio Top Chrome */}
      <header className="shrink-0 border-b border-[var(--kadr-border-hairline)] bg-[var(--kadr-bg-panel)] px-3 sm:px-5 py-2.5">
        <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2.5">
          {/* Brand & Identity */}
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex items-center gap-2 shrink-0">
              <KadrMarkIcon size={22} />
              <span className="text-[15px] font-semibold tracking-tight">
                {t('common.appName')}
              </span>
            </div>

            <span className="h-4 w-px bg-[var(--kadr-border-hairline)] hidden sm:inline-block" />

            {/* Editable Ed25519 Peer Identity Pill */}
            <div className="min-w-0 flex items-center gap-1.5 px-2 py-1 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)]">
              <KadrAvatar
                name={identity.displayName}
                hue={identity.avatarHue}
                avatarUrl={identity.avatarUrl}
                size="xs"
              />
              {editingName ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleSaveName();
                  }}
                  className="flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onBlur={() => void handleSaveName()}
                    autoFocus
                    maxLength={32}
                    placeholder={t('launch.profileNamePlaceholder')}
                    aria-label={t('launch.profileNameLabel')}
                    className="w-28 sm:w-36 bg-transparent text-xs text-[var(--kadr-text-primary)] focus:outline-none border-b border-[var(--kadr-accent)]"
                  />
                  <button
                    type="submit"
                    className="text-[var(--kadr-accent)] hover:opacity-80 cursor-pointer"
                    aria-label={t('common.save')}
                  >
                    <CheckIcon size={13} />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(identity.displayName);
                    setEditingName(true);
                  }}
                  className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer group"
                  title={t('launch.profileNameLabel')}
                >
                  <span className="text-xs font-medium text-[var(--kadr-text-primary)] truncate max-w-[110px] sm:max-w-[160px]">
                    {identity.displayName}
                  </span>
                  {identity.isVerifiedTelegram ? (
                    <ShieldCheckIcon
                      size={12}
                      className="shrink-0 text-[var(--kadr-status-info)]"
                    />
                  ) : null}
                  <span className="tabular-nums text-[10px] text-[var(--kadr-text-muted)] hidden md:inline">
                    {identity.publicKeyHex.slice(0, 6)}
                  </span>
                  <EditIcon
                    size={11}
                    className="shrink-0 text-[var(--kadr-text-muted)] group-hover:text-[var(--kadr-text-primary)]"
                  />
                </button>
              )}
            </div>
          </div>

          {/* Right Controls: Theme + Accent Swatches + EN/RU Switch */}
          <div className="flex items-center gap-2 flex-wrap">
            <KadrSegmented
              options={surfaceOptions}
              value={themeMode}
              onChange={setThemeMode}
              size="xs"
              className="shrink-0 whitespace-nowrap [&>button]:flex-none [&>button]:shrink-0 [&>button]:whitespace-nowrap"
            />
            <AccentPicker compact />
            <LocaleSwitch />
          </div>
        </div>
      </header>

      {/* Scrollable Launcher Workspace */}
      <main className="flex-1 min-h-0 overflow-y-auto kadr-scroll px-3 sm:px-5 py-4 sm:py-7">
        <div className="max-w-4xl mx-auto space-y-5">
          {errorBanner ? (
            <div className="rounded-lg px-3.5 py-2.5 text-xs bg-[color-mix(in_oklch,var(--kadr-status-danger)_14%,transparent)] border border-[color-mix(in_oklch,var(--kadr-status-danger)_40%,transparent)] text-[var(--kadr-status-danger)]">
              {errorBanner}
            </div>
          ) : null}

          {/* Primary Launch Console Panel */}
          <section className="rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] overflow-hidden">
            {/* Subtle 2px provider brand indicator bar */}
            <div
              className="h-0.5 w-full kadr-transition"
              style={{
                backgroundColor: matchedProviderToken
                  ? matchedProviderToken.oklch
                  : selectedFile
                    ? PROVIDER_BRAND_TOKENS['local-file'].oklch
                    : 'var(--kadr-accent)',
              }}
            />

            <div className="p-4 sm:p-5 space-y-4">
              <div className="flex items-baseline justify-between gap-3 flex-wrap">
                <p className="text-xs text-[var(--kadr-text-secondary)]">
                  {t('launch.subtitle')}
                </p>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {enabledProviders.map((plugin) => (
                    <span
                      key={plugin.id}
                      className="inline-flex items-center gap-1 text-[10px] text-[var(--kadr-text-muted)] px-1.5 py-0.5 rounded bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)]"
                    >
                      <ProviderBrandIcon providerId={plugin.id} size={10} />
                      <span>{PROVIDER_BRAND_TOKENS[plugin.id]?.label ?? plugin.name}</span>
                    </span>
                  ))}
                </div>
              </div>

              {/* Unified URL / iframe / Local File Dropzone */}
              <div
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className={`rounded-lg border kadr-transition-fast p-3 space-y-2.5 ${
                  isDraggingFile
                    ? 'border-[var(--kadr-accent)] bg-[var(--kadr-accent-subtle)]'
                    : 'border-[var(--kadr-border-strong)] bg-[var(--kadr-bg-canvas)]'
                }`}
              >
                {selectedFile ? (
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-[var(--kadr-border-hairline)]"
                        style={{
                          backgroundColor: 'color-mix(in oklch, oklch(0.76 0.16 75) 14%, transparent)',
                          color: PROVIDER_BRAND_TOKENS['local-file'].oklch,
                        }}
                      >
                        <FileVideoIcon size={16} />
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--kadr-text-primary)] truncate">
                          {selectedFile.name}
                        </div>
                        <div className="tabular-nums text-[11px] text-[var(--kadr-text-muted)]">
                          {(selectedFile.size / (1024 * 1024)).toFixed(1)} MB
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <KadrSegmented
                        size="xs"
                        value={localFileMode}
                        onChange={setLocalFileMode}
                        options={[
                          { value: 'hash-match', label: t('localFile.modeHashMatch') },
                          { value: 'webrtc-broadcast', label: t('localFile.modeWebRtcStream') },
                        ]}
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedFile(null)}
                        aria-label={t('common.clear')}
                        className="p-1 rounded text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                      >
                        <CloseIcon size={14} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--kadr-text-muted)] shrink-0">
                      {resolvedMedia ? (
                        <ProviderBrandIcon providerId={resolvedMedia.providerId} size={16} />
                      ) : (
                        <LinkIcon size={16} />
                      )}
                    </span>
                    <input
                      type="text"
                      value={mediaInput}
                      onChange={(e) => {
                        setMediaInput(e.target.value);
                        setInputError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void handleOpenRoom();
                        }
                      }}
                      placeholder={t('launch.inputPlaceholder')}
                      className="min-w-0 flex-1 bg-transparent text-sm text-[var(--kadr-text-primary)] placeholder:text-[var(--kadr-text-muted)] focus:outline-none"
                    />
                    {mediaInput ? (
                      <button
                        type="button"
                        onClick={() => {
                          setMediaInput('');
                          setInputError(null);
                        }}
                        aria-label={t('common.clear')}
                        className="p-1 text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                      >
                        <CloseIcon size={14} />
                      </button>
                    ) : null}
                  </div>
                )}

                {/* Live Provider Recognition Pill */}
                {resolvedMedia && !selectedFile ? (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--kadr-border-hairline)] flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium border"
                        style={{
                          borderColor: `color-mix(in oklch, ${matchedProviderToken?.oklch ?? 'var(--kadr-accent)'} 45%, transparent)`,
                          backgroundColor: `color-mix(in oklch, ${matchedProviderToken?.oklch ?? 'var(--kadr-accent)'} 14%, transparent)`,
                          color: 'var(--kadr-text-primary)',
                        }}
                      >
                        <ProviderBrandIcon providerId={resolvedMedia.providerId} size={12} />
                        <span>{matchedProviderToken?.label ?? resolvedMedia.providerId}</span>
                      </span>
                      <span className="text-xs text-[var(--kadr-text-secondary)] truncate">
                        {resolvedMedia.title || resolvedMedia.sourceId}
                      </span>
                      {resolvedMedia.isLive ? (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[color-mix(in_oklch,var(--kadr-status-danger)_20%,transparent)] text-[var(--kadr-status-danger)]">
                          {t('common.live')}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2 tabular-nums text-[11px] text-[var(--kadr-text-muted)]">
                      <span>{resolvedMedia.aspectHint}</span>
                      {typeof resolvedMedia.startSeconds === 'number' &&
                      resolvedMedia.startSeconds > 0 ? (
                        <span>@{formatTimecode(resolvedMedia.startSeconds)}</span>
                      ) : null}
                    </div>
                  </div>
                ) : !selectedFile ? (
                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--kadr-border-hairline)] flex-wrap">
                    <span className="text-[11px] text-[var(--kadr-text-muted)]">
                      {t('launch.dropFileHint')}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="video/*,audio/*,.mkv,.webm,.mp4,.m4v"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) {
                            setSelectedFile(f);
                            setMediaInput('');
                            setInputError(null);
                          }
                          e.target.value = '';
                        }}
                      />
                      <KadrButton
                        size="xs"
                        variant="secondary"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <FileVideoIcon size={13} />
                        <span>{t('launch.pickFile')}</span>
                      </KadrButton>
                      {canDisplayCapture ? (
                        <KadrButton
                          size="xs"
                          variant="secondary"
                          disabled={busy}
                          onClick={() => void handleOpenRoom({ startTabCapture: true })}
                        >
                          <ScreenShareIcon size={13} />
                          <span>{t('launch.shareTab')}</span>
                        </KadrButton>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>

              {inputError ? (
                <p className="text-xs text-[var(--kadr-status-danger)]">{inputError}</p>
              ) : null}

              {/* Governance Preset Selector */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--kadr-text-muted)]">
                  {t('launch.governanceLabel')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {governanceOptions.map((opt) => {
                    const active = governancePreset === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setGovernancePreset(opt.id)}
                        className={`text-left rounded-lg px-3 py-2 border kadr-transition-fast cursor-pointer ${
                          active
                            ? 'bg-[var(--kadr-accent-subtle)] border-[var(--kadr-accent-border)]'
                            : 'bg-[var(--kadr-bg-canvas)] border-[var(--kadr-border-hairline)] hover:border-[var(--kadr-border-strong)]'
                        }`}
                      >
                        <div className="text-xs font-semibold text-[var(--kadr-text-primary)]">
                          {opt.title}
                        </div>
                        <div className="text-[11px] text-[var(--kadr-text-secondary)] mt-0.5 leading-snug">
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Primary Action Row */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <KadrButton
                  variant="primary"
                  size="md"
                  disabled={busy}
                  onClick={() => void handleOpenRoom()}
                  className="flex-1 sm:flex-initial min-w-[160px]"
                >
                  <span>
                    {mediaInput.trim() || selectedFile
                      ? t('launch.openRoom')
                      : t('launch.enterRoomEmpty')}
                  </span>
                </KadrButton>

                <KadrButton
                  variant="secondary"
                  size="md"
                  disabled={busy}
                  onClick={() => void handleOpenRoom({ startCountdown: true })}
                  title={t('countdown.subtitle')}
                >
                  <TimerIcon size={15} />
                  <span>{t('countdown.title')}</span>
                </KadrButton>
              </div>
            </div>
          </section>

          {/* Lower Split: Join by Link + IndexedDB Recent Rooms */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
            {/* Join Existing Room */}
            <section className="md:col-span-5 rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--kadr-text-secondary)]">
                  {t('launch.joinRoom')}
                </h2>
                <p className="text-[11px] text-[var(--kadr-text-muted)] leading-snug">
                  {t('invite.e2eeNote')}
                </p>
              </div>

              <form onSubmit={(e) => void handleJoinSubmit(e)} className="space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={joinInput}
                    onChange={(e) => {
                      setJoinInput(e.target.value);
                      setJoinError(null);
                    }}
                    placeholder={t('launch.joinCodePlaceholder')}
                    className="min-w-0 flex-1 h-9 px-2.5 rounded-md bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] text-xs text-[var(--kadr-text-primary)] placeholder:text-[var(--kadr-text-muted)] focus:outline-none focus:border-[var(--kadr-accent)]"
                  />
                  <KadrButton
                    type="submit"
                    variant="secondary"
                    size="md"
                    disabled={busy || !joinInput.trim()}
                  >
                    {t('launch.joinRoom')}
                  </KadrButton>
                </div>
                {joinError ? (
                  <p className="text-[11px] text-[var(--kadr-status-danger)]">{joinError}</p>
                ) : null}
              </form>
            </section>

            {/* Recent Rooms from IndexedDB */}
            <section className="md:col-span-7 rounded-xl bg-[var(--kadr-bg-panel)] border border-[var(--kadr-border-hairline)] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--kadr-text-secondary)]">
                    {t('launch.recentRooms')}
                  </h2>
                  {recentRooms.length > 0 ? (
                    <span className="tabular-nums text-[11px] text-[var(--kadr-text-muted)]">
                      {formatCount(recentRooms.length, 'room')}
                    </span>
                  ) : null}
                </div>
                {recentRooms.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => void onClearRecentRooms()}
                    className="text-[11px] text-[var(--kadr-text-muted)] hover:text-[var(--kadr-text-primary)] cursor-pointer"
                  >
                    {t('launch.clearRecent')}
                  </button>
                ) : null}
              </div>

              {recentRooms.length === 0 ? (
                <div className="py-5 text-center text-xs text-[var(--kadr-text-muted)] border border-dashed border-[var(--kadr-border-hairline)] rounded-lg">
                  {t('launch.noRecentRooms')}
                </div>
              ) : (
                <ul className="space-y-1.5 max-h-52 overflow-y-auto kadr-scroll pr-0.5">
                  {recentRooms.map((room) => {
                    const pid = room.providerId as ProviderId | undefined;
                    return (
                      <li
                        key={room.roomId}
                        className="group flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 bg-[var(--kadr-bg-canvas)] border border-[var(--kadr-border-hairline)] hover:border-[var(--kadr-border-strong)] kadr-transition-fast"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            void onJoinInvite({
                              roomId: room.roomId,
                              roomSecret: room.roomSecret,
                            })
                          }
                          className="min-w-0 flex-1 flex items-center gap-2.5 text-left cursor-pointer"
                        >
                          <span className="shrink-0">
                            {pid ? (
                              <ProviderBrandIcon providerId={pid} size={15} />
                            ) : (
                              <KadrMarkIcon size={15} />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-xs font-medium text-[var(--kadr-text-primary)] truncate">
                              {room.title || room.roomId}
                            </span>
                            <span className="flex items-center gap-2 text-[10px] text-[var(--kadr-text-muted)]">
                              <span className="tabular-nums">{room.roomId}</span>
                              <span>·</span>
                              <span className="tabular-nums">
                                {formatRelativeTime(room.lastJoinedAt, locale)}
                              </span>
                              {room.isHost ? (
                                <>
                                  <span>·</span>
                                  <span>{t('common.host')}</span>
                                </>
                              ) : null}
                            </span>
                          </span>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          <KadrButton
                            size="xs"
                            variant="ghost"
                            onClick={() =>
                              void onJoinInvite({
                                roomId: room.roomId,
                                roomSecret: room.roomSecret,
                              })
                            }
                          >
                            {t('launch.rejoin')}
                          </KadrButton>
                          <button
                            type="button"
                            onClick={() => void onRemoveRecentRoom(room.roomId)}
                            aria-label={t('common.remove')}
                            className="p-1 rounded text-[var(--kadr-text-muted)] hover:text-[var(--kadr-status-danger)] opacity-60 group-hover:opacity-100 cursor-pointer"
                          >
                            <TrashIcon size={13} />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
