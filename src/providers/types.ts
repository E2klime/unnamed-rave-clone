export type ProviderId =
  | 'youtube'
  | 'twitch'
  | 'vkvideo'
  | 'rutube'
  | 'direct-media'
  | 'local-file'
  | 'vimeo'
  | 'okru';

export type AspectHint = '16:9' | '9:16' | '21:9' | '4:3' | 'audio';

export type AspectFitMode = 'fit' | 'fill' | 'vertical-stage';

export type ResolutionCap = 'auto' | '360p' | '480p' | '720p' | '1080p' | 'max';

export interface LocalFileFingerprint {
  readonly fileName: string;
  readonly byteLength: number;
  readonly mimeType: string;
  /** Partial SHA-256 over first 2 MB + middle 2 MB + last 2 MB + byte length */
  readonly partialSha256Hex: string;
  readonly sampleBytesPerSlice: number;
}

export interface WebRtcBroadcastConfig {
  readonly sourceKind: 'local-file' | 'display-media';
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly maxFps: 30 | 60;
  readonly maxBitrateKbps: number;
  readonly includeAudio: boolean;
}

export interface ParsedMediaRef {
  readonly providerId: ProviderId;
  readonly sourceId: string;
  readonly canonicalUrl: string;
  readonly originalInput: string;
  readonly title?: string;
  readonly thumbnailUrl?: string;
  readonly durationSeconds?: number;
  readonly startSeconds?: number;
  readonly isLive?: boolean;
  readonly aspectHint: AspectHint;
  readonly playlistId?: string;
  readonly channelName?: string;
  readonly extra?: Readonly<Record<string, string>>;
  readonly localFingerprint?: LocalFileFingerprint;
}

export interface ProviderCapabilities {
  readonly isLive: boolean;
  readonly canSeek: boolean;
  readonly canSetPlaybackRate: boolean;
  readonly canSelectQualityProgrammatically: boolean;
  readonly requiresNativeControlsForQuality: boolean;
  readonly supportsAudioDuckingGainNode: boolean;
  readonly supportsAmbientCanvas: boolean;
  readonly supportsSubtitles: boolean;
  readonly supportsStreamChat: boolean;
  readonly supportsPictureInPicture: boolean;
  readonly supportsAudioOnlyMode: boolean;
}

export interface QualityLevel {
  readonly id: string;
  readonly label: string;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
  readonly bitrateKbps?: number;
  readonly isAuto?: boolean;
}

export interface AudioTrackOption {
  readonly id: string;
  readonly label: string;
  readonly language?: string;
  readonly isDefault?: boolean;
}

export interface SubtitleCue {
  readonly id: string;
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly text: string;
}

export interface SubtitleTrackData {
  readonly id: string;
  readonly label: string;
  readonly language?: string;
  readonly format: 'vtt' | 'srt';
  readonly rawContent: string;
  readonly cues: readonly SubtitleCue[];
  readonly addedByPeerId?: string;
}

export interface SubtitleStylePrefs {
  readonly enabled: boolean;
  readonly fontSizePx: number;
  readonly bottomOffsetPct: number;
  readonly backgroundOpacity: number;
  readonly timeOffsetSeconds: number;
}

export type ProviderPlaybackStatus =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'error';

export interface ProviderPlaybackState {
  readonly status: ProviderPlaybackStatus;
  readonly currentTime: number;
  readonly duration: number | null;
  readonly playbackRate: number;
  readonly volume: number;
  readonly muted: boolean;
  readonly bufferedAheadSeconds: number;
  readonly isLive: boolean;
  readonly liveEdgeLatencySeconds?: number;
  readonly activeQualityId: string;
  readonly activeAudioTrackId?: string;
  readonly autoplayBlocked: boolean;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface ProviderTelemetry {
  readonly resolution?: string;
  readonly fps?: number;
  readonly bitrateKbps?: number;
  readonly codecs?: string;
  readonly bufferedAheadSeconds: number;
  readonly droppedFrames?: number;
  readonly totalFrames?: number;
  readonly liveLatencySeconds?: number;
  readonly sourceLabel: string;
}

export type ProviderEvent =
  | { readonly type: 'ready'; readonly duration: number | null }
  | { readonly type: 'stateChange'; readonly state: ProviderPlaybackState }
  | { readonly type: 'timeUpdate'; readonly currentTime: number; readonly bufferedAheadSeconds: number }
  | { readonly type: 'buffering'; readonly isBuffering: boolean }
  | { readonly type: 'ended' }
  | { readonly type: 'qualitiesChanged'; readonly levels: readonly QualityLevel[]; readonly activeId: string }
  | { readonly type: 'audioTracksChanged'; readonly tracks: readonly AudioTrackOption[]; readonly activeId?: string }
  | { readonly type: 'autoplayBlocked'; readonly reason: string }
  | {
      readonly type: 'embedBlocked';
      readonly code: string;
      readonly message: string;
      readonly suggestTabCapture: boolean;
    }
  | {
      readonly type: 'userInteraction';
      readonly action: 'play' | 'pause' | 'seek';
      readonly timeSeconds: number;
    }
  | { readonly type: 'localStreamReady'; readonly stream: MediaStream }
  | {
      readonly type: 'error';
      readonly code: string;
      readonly message: string;
      readonly recoverable: boolean;
    };

export interface ProviderMountEnv {
  readonly isMobile: boolean;
  readonly isTelegramMiniApp: boolean;
  readonly initialVolume: number;
  readonly initialMuted: boolean;
  readonly aspectFitMode: AspectFitMode;
  readonly nativeControlsPassthrough: boolean;
  readonly maxResolutionCap: ResolutionCap;
  readonly audioOnlyMode: boolean;
  readonly dialogueNormalizerEnabled: boolean;
  readonly localFile?: File;
  readonly remoteMediaStream?: MediaStream;
  readonly broadcastConfig?: WebRtcBroadcastConfig;
  readonly sharedSubtitles?: readonly SubtitleTrackData[];
  readonly activeSubtitleId?: string | null;
  readonly subtitleStyle?: SubtitleStylePrefs;
  readonly onAttachVideoElement?: (video: HTMLVideoElement | null) => void;
  readonly onAmbientCanvasSource?: (video: HTMLVideoElement | null) => void;
}

export interface MediaProviderInstance {
  readonly providerId: ProviderId;
  readonly mediaRef: ParsedMediaRef;
  readonly capabilities: ProviderCapabilities;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(seconds: number): Promise<void>;
  setPlaybackRate(rate: number): Promise<void>;
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  setDuckingMultiplier?(multiplier: number): void;
  setNativeControlsPassthrough?(enabled: boolean): void;
  setAspectFitMode?(mode: AspectFitMode): void;
  setAudioOnlyMode?(enabled: boolean): void;
  setDialogueNormalizer?(enabled: boolean): void;
  setMaxResolutionCap?(cap: ResolutionCap): void;
  setSubtitles?(
    tracks: readonly SubtitleTrackData[],
    activeId: string | null,
    style: SubtitleStylePrefs
  ): void;
  attachLocalFile?(file: File): Promise<LocalFileFingerprint>;
  attachRemoteStream?(stream: MediaStream | null): void;
  updateBroadcastConfig?(config: Partial<WebRtcBroadcastConfig>): Promise<void>;
  requestPictureInPicture?(): Promise<boolean>;
  getVideoElement?(): HTMLVideoElement | null;
  getQualityLevels(): readonly QualityLevel[];
  setQuality(id: string): Promise<void>;
  getAudioTracks?(): readonly AudioTrackOption[];
  setAudioTrack?(id: string): Promise<void>;
  getTelemetry(): ProviderTelemetry;
  getState(): ProviderPlaybackState;
  onEvent(cb: (event: ProviderEvent) => void): () => void;
  destroy(): void;
}

export interface MediaProviderPlugin {
  readonly id: ProviderId;
  readonly name: string;
  readonly brandColor: string;
  readonly domains: readonly string[];
  readonly iconSvgPath: string;
  readonly iconViewBox?: string;
  readonly enabledByDefault: boolean;
  readonly capabilities: ProviderCapabilities;
  match(input: string): ParsedMediaRef | null;
  fetchMetadata?(ref: ParsedMediaRef, signal?: AbortSignal): Promise<Partial<ParsedMediaRef>>;
  mount(
    container: HTMLElement,
    mediaRef: ParsedMediaRef,
    env: ProviderMountEnv
  ): Promise<MediaProviderInstance>;
}
