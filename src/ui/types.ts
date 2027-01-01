import type { RecentRoomRecord } from '../platform/storage';
import type {
  PeerIdentity,
  PlatformBridge,
  RoomInvitePayload,
  RoomShareLinks,
} from '../platform/types';
import type {
  AudioTrackOption,
  LocalFileFingerprint,
  MediaProviderInstance,
  ParsedMediaRef,
  ProviderPlaybackState,
  ProviderTelemetry,
  QualityLevel,
  WebRtcBroadcastConfig,
} from '../providers/types';
import type {
  GovernancePreset,
  RoomSessionController,
  RoomSessionViewModel,
} from '../sync/types';
import type { VoiceEngine, VoiceEngineState } from '../voice/types';

export interface StageMediaController {
  /** Mount element container callback or ref for attaching active MediaProviderInstance */
  readonly mountContainerRef: (el: HTMLDivElement | null) => void;
  /** Currently mounted provider instance (if any) */
  readonly providerInstance: MediaProviderInstance | null;
  /** Live playback state snapshot from active provider */
  readonly playbackState: ProviderPlaybackState;
  /** Real telemetry queried from HTMLVideoElement / Twitch / HLS / WebRTC */
  readonly telemetry: ProviderTelemetry | null;
  /** Programmatic quality levels reported by active provider */
  readonly qualityLevels: readonly QualityLevel[];
  /** Audio tracks reported by active provider */
  readonly audioTracks: readonly AudioTrackOption[];
  /** Live HTMLVideoElement reference for AmbientEdgeCanvas (direct/local streams) */
  readonly ambientVideoElement: HTMLVideoElement | null;
  /** True when mobile WebView/browser requires a single user gesture to unlock audio & autoplay */
  readonly needsAudioUnlock: boolean;
  /** Set when YouTube 101/150 or iframe blocks embedding */
  readonly embedBlocked: {
    readonly code: string;
    readonly message: string;
    readonly suggestTabCapture: boolean;
  } | null;
  /** Local file Mode A hash verification status */
  readonly localFileStatus: {
    readonly state: 'idle' | 'hashing' | 'matched' | 'mismatch';
    readonly selectedFileName?: string;
    readonly fingerprint?: LocalFileFingerprint;
  };
  /** Host WebRTC broadcast status & live config */
  readonly broadcastState: {
    readonly active: boolean;
    readonly config: WebRtcBroadcastConfig;
  };
  /** Synchronously invoked inside pointerup/click handler to unlock AudioContext + play + snap */
  readonly onUnlockAudio: () => void | Promise<void>;
  /** Set programmatic quality level */
  readonly onSelectQuality: (qualityId: string) => void | Promise<void>;
  /** Set audio track */
  readonly onSelectAudioTrack: (trackId: string) => void | Promise<void>;
  /** Toggle Picture-in-Picture */
  readonly onTogglePiP: () => void | Promise<void>;
  /** Attach a local File for Mode A Hash-Match or Mode B WebRTC Stream */
  readonly onSelectLocalFile: (
    file: File,
    mode?: 'hash-match' | 'webrtc-broadcast'
  ) => void | Promise<void>;
  /** Start desktop/tab capture broadcast (getDisplayMedia) */
  readonly onStartTabCapture: (config?: Partial<WebRtcBroadcastConfig>) => void | Promise<void>;
  /** Update live WebRTC broadcast resolution/FPS/bitrate */
  readonly onUpdateBroadcastConfig: (patch: Partial<WebRtcBroadcastConfig>) => void | Promise<void>;
  /** Stop active WebRTC broadcast */
  readonly onStopBroadcast: () => void | Promise<void>;
  /** Dismiss embed blocked alert */
  readonly onDismissEmbedBlocked?: () => void;
}

export interface LaunchRoomPayload {
  readonly initialMedia?: ParsedMediaRef;
  readonly localFile?: File;
  readonly localFileMode?: 'hash-match' | 'webrtc-broadcast';
  readonly startTabCapture?: boolean;
  readonly startCountdown?: boolean;
  readonly governancePreset: GovernancePreset;
}

export interface LaunchConsoleProps {
  readonly identity: PeerIdentity;
  readonly bridge: PlatformBridge;
  readonly recentRooms: readonly RecentRoomRecord[];
  readonly onUpdateDisplayName: (name: string) => Promise<void> | void;
  readonly onOpenRoom: (payload: LaunchRoomPayload) => Promise<void> | void;
  readonly onJoinInvite: (invite: RoomInvitePayload) => Promise<void> | void;
  readonly onRemoveRecentRoom: (roomId: string) => Promise<void> | void;
  readonly onClearRecentRooms: () => Promise<void> | void;
  readonly errorBanner?: string | null;
}

export interface RoomWorkspaceProps {
  readonly bridge: PlatformBridge;
  readonly identity: PeerIdentity;
  readonly session: RoomSessionController;
  readonly viewModel: RoomSessionViewModel;
  readonly stage: StageMediaController;
  readonly voiceEngine: VoiceEngine;
  readonly voiceState: VoiceEngineState;
  readonly shareLinks: RoomShareLinks | null;
  readonly streamChatStatus?: 'idle' | 'connecting' | 'connected' | 'disconnected';
  readonly onLeaveRoom: () => void | Promise<void>;
  readonly onForceRelayFallback: (enabled: boolean) => void;
  readonly onApplyNetworkConfig?: () => void | Promise<void>;
  readonly onRefreshTelemetry?: () => void | Promise<void>;
}
