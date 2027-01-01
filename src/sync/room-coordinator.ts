import type { PeerIdentity, PlatformBridge } from '../platform/types';
import type { ProviderPlaybackState } from '../providers/types';
import {
  bytesToBase64Url,
  bytesToHex,
  generateMessageId,
} from '../transport/crypto';
import type {
  NetworkUserConfig,
  StreamChatMessage,
  TransportBus,
  TransportEnvelope,
  TransportHealthSummary,
} from '../transport/types';
import { CristianClockEstimator } from './cristian';
import { HostFailoverWatchdog } from './failover';
import { PllSyncEngine, projectTargetPositionSeconds } from './pll';
import {
  addPendingKnock,
  appendChatMessage,
  applyRoomAction,
  canPerformAction,
  canonicalActionBytes,
  createInitialSnapshot,
  evaluateBufferingWait,
  getParticipantRole,
  isPeerBanned,
  markParticipantDisconnected,
  mergeSnapshots,
  upsertParticipant,
  verifySignedAction,
} from './state-machine';
import type {
  AttributionNotice,
  BindableMediaPlayer,
  CreateRoomOptions,
  CristianProbePayload,
  CristianReplyPayload,
  DriftStrictness,
  ParticipantRole,
  ParticipantState,
  PendingKnockEntry,
  PlaybackReference,
  ReactionEvent,
  ReactionKind,
  ReplicatedRoomSnapshot,
  RoomActionPayload,
  RoomChatMessage,
  RoomSessionController,
  RoomSessionViewModel,
  SignedRoomAction,
} from './types';
import { ClockWorkerClient } from './worker-client';

const IDB_DB_NAME = 'kadr-sync-snapshots-v1';
const IDB_STORE_NAME = 'snapshots';
const BASE62_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const PARTICIPANT_STALE_MS = 15_000;
const MAX_ATTRIBUTIONS = 12;
const MAX_REACTIONS = 30;
const MAX_STREAM_CHAT = 200;
const MAX_SEEN_ACTION_IDS = 4096;
const ED25519_PUBKEY_HEX_RE = /^[0-9a-fA-F]{64}$/;

interface CapableBindablePlayer extends BindableMediaPlayer {
  readonly capabilities?: {
    readonly canSetPlaybackRate?: boolean;
    readonly canSeek?: boolean;
  };
}

function derivePeerIdFromPublicKeyHex(publicKeyHex: string): string {
  return `k_${publicKeyHex.slice(0, 16).toLowerCase()}`;
}

function isValidPresenceIdentity(
  senderPeerId: string,
  participant: ParticipantState,
  existing: ParticipantState | undefined
): boolean {
  if (!participant.peerId || participant.peerId !== senderPeerId) {
    return false;
  }
  if (
    typeof participant.publicKeyHex !== 'string' ||
    !ED25519_PUBKEY_HEX_RE.test(participant.publicKeyHex)
  ) {
    return false;
  }
  const normalizedPub = participant.publicKeyHex.toLowerCase();
  const derivedPeerId = derivePeerIdFromPublicKeyHex(normalizedPub);

  if (existing) {
    if (existing.publicKeyHex.toLowerCase() !== normalizedPub) {
      return false;
    }
    if (senderPeerId.startsWith('k_') && senderPeerId !== derivedPeerId) {
      return false;
    }
    return true;
  }

  return senderPeerId === derivedPeerId;
}

interface PresenceBeaconPayload {
  readonly participant: ParticipantState;
  readonly leaving?: boolean;
}

interface HostHeartbeatPayload {
  readonly hostEpoch: number;
  readonly lamport: number;
  readonly hostNowMs: number;
  readonly playback: PlaybackReference;
}

interface VoiceActivityPayload {
  readonly isInVoice: boolean;
  readonly isSpeaking: boolean;
  readonly isVoiceMuted: boolean;
}

interface KnockDecisionPayload {
  readonly targetPeerId: string;
  readonly approved: boolean;
  readonly reason?: string;
}

export interface RoomCoordinatorDeps {
  readonly platform: PlatformBridge;
  readonly transport: TransportBus;
  readonly getNetworkConfig: () => NetworkUserConfig;
  readonly persistSnapshot?: (snapshot: ReplicatedRoomSnapshot) => Promise<void>;
  readonly loadSnapshot?: (roomId: string) => Promise<ReplicatedRoomSnapshot | null>;
}

function generateSafeRoomId(length = 12): string {
  const bytes = new Uint8Array(length * 2);
  let out = '';
  const maxUnbiased = Math.floor(256 / BASE62_CHARS.length) * BASE62_CHARS.length;
  while (out.length < length) {
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && out.length < length; i += 1) {
      const b = bytes[i]!;
      if (b < maxUnbiased) {
        out += BASE62_CHARS[b % BASE62_CHARS.length]!;
      }
    }
  }
  return out;
}

function generateSafeRoomSecret(byteLength = 24): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

function openSnapshotDb(): Promise<IDBDatabase | null> {
  if (typeof globalThis.indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = globalThis.indexedDB.open(IDB_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
          db.createObjectStore(IDB_STORE_NAME, { keyPath: 'roomId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function defaultSaveSnapshot(snapshot: ReplicatedRoomSnapshot): Promise<void> {
  const db = await openSnapshotDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      tx.objectStore(IDB_STORE_NAME).put(snapshot);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function defaultLoadSnapshot(
  roomId: string
): Promise<ReplicatedRoomSnapshot | null> {
  const db = await openSnapshotDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const req = tx.objectStore(IDB_STORE_NAME).get(roomId);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as ReplicatedRoomSnapshot | undefined) ?? null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

function identityToParticipant(
  identity: PeerIdentity,
  role: ParticipantRole,
  joinedAtMs: number
): ParticipantState {
  return {
    peerId: identity.peerId,
    publicKeyHex: identity.publicKeyHex,
    displayName: identity.displayName,
    username: identity.username,
    avatarUrl: identity.avatarUrl,
    avatarHue: identity.avatarHue,
    telegramUserId: identity.telegramUserId,
    isVerifiedTelegram: identity.isVerifiedTelegram,
    role,
    joinedAtMs,
    lastSeenAtMs: joinedAtMs,
    isConnected: true,
    isBuffering: false,
    driftMs: 0,
    isSpeaking: false,
    isVoiceMuted: true,
    isInVoice: false,
  };
}

/**
 * Host-authoritative synchronized room coordinator tying together:
 *  - Dedicated Web Worker timer loop (`ClockWorkerClient`)
 *  - Cristian 5-sample median clock estimator
 *  - 3-tier smooth PLL drift engine + Anti-Spoiler Live Sync
 *  - Lamport-clocked room reducer with Ed25519 action signature verification
 *  - Deterministic Host Failover watchdog + IndexedDB snapshot cache
 *  - Neutral Transport Bus (WebRTC DC + BroadcastChannel + Nostr + WS + Tracker + Matrix)
 */
export function createRoomSessionController(
  deps: RoomCoordinatorDeps
): RoomSessionController {
  const persistSnapshot = deps.persistSnapshot ?? defaultSaveSnapshot;
  const loadSnapshot = deps.loadSnapshot ?? defaultLoadSnapshot;

  const clockWorker = new ClockWorkerClient();
  const cristian = new CristianClockEstimator();
  const pll = new PllSyncEngine('balanced', 0);
  const failover = new HostFailoverWatchdog();

  let identity: PeerIdentity | null = null;
  let roomId: string | null = null;
  let roomSecret: string | null = null;
  let snapshot: ReplicatedRoomSnapshot | null = null;
  let boundPlayer: BindableMediaPlayer | null = null;
  let connectionStatus: RoomSessionViewModel['connectionStatus'] = 'idle';
  let errorMessage: string | undefined;
  let joinedAtMs = Date.now();
  let lamportCounter = 0;

  let localPlaybackState: ProviderPlaybackState | null = null;
  let localVoiceState = { isInVoice: false, isSpeaking: false, isVoiceMuted: true };
  let lastReportedBuffering = false;
  let lastChatSentAtMs = 0;
  let lastReactionSentAtMs = 0;
  let lastAppliedPlaybackRevision = 0;
  let lastLoadedMediaKey = '';
  let knockedAccepted = false;
  let hasReceivedLiveSnapshot = false;
  let claimingHostEpoch: number | null = null;

  const bufferingSinceMs = new Map<string, number>();
  const approvedKnockPeerIds = new Set<string>();
  const seenActionIds = new Set<string>();
  const actorLastLamport = new Map<string, number>();
  const peerLastChatAtMs = new Map<string, number>();
  const peerLastReactionAtMs = new Map<string, number>();
  const recentAttributions: AttributionNotice[] = [];
  const recentReactions: ReactionEvent[] = [];
  const streamChat: StreamChatMessage[] = [];
  let transportHealth: TransportHealthSummary = deps.transport.getHealthSummary();

  const listeners = new Set<(vm: RoomSessionViewModel) => void>();

  const rememberActionId = (actionId: string): void => {
    seenActionIds.add(actionId);
    while (seenActionIds.size > MAX_SEEN_ACTION_IDS) {
      const oldest = seenActionIds.values().next().value;
      if (oldest === undefined) break;
      seenActionIds.delete(oldest);
    }
  };

  const getBoundPlayerCapabilities = () =>
    (boundPlayer as CapableBindablePlayer | null)?.capabilities;

  const isLocalHost = (): boolean =>
    Boolean(snapshot && identity && snapshot.hostPeerId === identity.peerId);

  const getLocalRole = (): ParticipantRole => {
    if (!snapshot || !identity) return 'viewer';
    return getParticipantRole(snapshot, identity.peerId) ?? 'viewer';
  };

  const buildViewModel = (): RoomSessionViewModel => ({
    connectionStatus,
    roomId,
    roomSecret,
    localPeerId: identity?.peerId ?? '',
    localRole: getLocalRole(),
    isHost: isLocalHost(),
    snapshot,
    diagnostics: pll.getDiagnostics(),
    transportHealth,
    recentAttributions: [...recentAttributions],
    recentReactions: [...recentReactions],
    streamChat: [...streamChat],
    errorMessage,
  });

  const emitViewModel = (): void => {
    const vm = buildViewModel();
    for (const cb of listeners) {
      cb(vm);
    }
  };

  const pushAttribution = (notice: AttributionNotice): void => {
    recentAttributions.unshift(notice);
    if (recentAttributions.length > MAX_ATTRIBUTIONS) {
      recentAttributions.length = MAX_ATTRIBUTIONS;
    }
  };

  const syncBufferingTimestamps = (snap: ReplicatedRoomSnapshot, nowMs: number): void => {
    const activeIds = new Set<string>();
    for (const p of snap.participants) {
      if (p.isConnected && p.isBuffering) {
        activeIds.add(p.peerId);
        if (!bufferingSinceMs.has(p.peerId)) {
          bufferingSinceMs.set(p.peerId, nowMs);
        }
      }
    }
    for (const peerId of Array.from(bufferingSinceMs.keys())) {
      if (!activeIds.has(peerId)) {
        bufferingSinceMs.delete(peerId);
      }
    }
  };

  const commitSnapshot = (
    next: ReplicatedRoomSnapshot,
    options: { readonly broadcast?: boolean; readonly persist?: boolean } = {}
  ): void => {
    snapshot = next;
    lamportCounter = Math.max(lamportCounter, next.lamport.counter);
    syncBufferingTimestamps(next, Date.now());

    if (identity) {
      const amHost = next.hostPeerId === identity.peerId;
      clockWorker.setRole(amHost);
      deps.transport.updateRole(
        amHost,
        next.participants.filter((p) => p.isConnected).map((p) => p.peerId)
      );
    }

    if (options.persist !== false) {
      void persistSnapshot(next);
    }

    if (options.broadcast) {
      void deps.transport.send({
        kind: 'room-snapshot',
        lamport: next.lamport.counter,
        reliability: 'reliable-ordered',
        payload: next,
      });
    }

    void alignBoundPlayerToSnapshot(next, false);
    emitViewModel();
  };

  const signAction = async (
    action: RoomActionPayload
  ): Promise<SignedRoomAction> => {
    const me = identity ?? (await deps.platform.getIdentity());
    identity = me;
    lamportCounter += 1;
    const unsigned: Omit<SignedRoomAction, 'signatureHex'> = {
      actionId: generateMessageId(),
      actorPeerId: me.peerId,
      actorName: me.displayName,
      lamport: lamportCounter,
      timestampMs: Date.now(),
      action,
    };

    let signatureHex: string | undefined;
    try {
      const bytes = canonicalActionBytes(unsigned);
      const sig = await deps.platform.signPayload(bytes);
      if (sig.byteLength === 64) {
        signatureHex = bytesToHex(sig);
      }
    } catch {
      // Allow graceful operation if platform bridge keypair is unavailable in test mocks
    }

    return {
      ...unsigned,
      ...(signatureHex ? { signatureHex } : {}),
    };
  };

  const verifyIncomingSignedAction = async (
    signedAction: SignedRoomAction,
    currentSnapshot: ReplicatedRoomSnapshot
  ): Promise<boolean> => {
    const participant = currentSnapshot.participants.find(
      (p) => p.peerId === signedAction.actorPeerId
    );
    if (
      !participant ||
      !participant.publicKeyHex ||
      !ED25519_PUBKEY_HEX_RE.test(participant.publicKeyHex) ||
      !signedAction.signatureHex
    ) {
      return false;
    }
    if (verifySignedAction(signedAction, participant.publicKeyHex)) {
      return true;
    }
    // Fallback to platform verifier if custom verifier is provided
    try {
      const { signatureHex, ...unsigned } = signedAction;
      const bytes = canonicalActionBytes(unsigned);
      const sigMatches = await deps.platform.verifySignature(
        participant.publicKeyHex,
        bytes,
        Uint8Array.from(
          signatureHex.match(/.{1,2}/g)?.map((byte) => Number.parseInt(byte, 16)) ?? []
        )
      );
      return sigMatches;
    } catch {
      return false;
    }
  };

  const alignBoundPlayerToSnapshot = async (
    snap: ReplicatedRoomSnapshot,
    forceImmediateSeek: boolean
  ): Promise<void> => {
    if (!boundPlayer || !identity) return;
    const ref = snap.playback;
    const mediaKey = ref.media
      ? `${ref.media.providerId}:${ref.media.sourceId}:${ref.media.canonicalUrl}`
      : '';
    const isNewMedia = mediaKey !== lastLoadedMediaKey;
    const isNewRevision = ref.revision !== lastAppliedPlaybackRevision;

    if (isNewMedia) {
      lastLoadedMediaKey = mediaKey;
      pll.resetCooldown();
    }
    if (isNewRevision) {
      lastAppliedPlaybackRevision = ref.revision;
    }

    if (!ref.media) return;

    const playerState = boundPlayer.getState();
    const capabilities = getBoundPlayerCapabilities();
    const amHost = snap.hostPeerId === identity.peerId;
    const clockEstimate = amHost
      ? { offsetMs: 0, rttMs: 0, jitterMs: 0, sampleCount: 1, lastUpdatedAtMs: Date.now() }
      : cristian.getEstimate();

    if (ref.status === 'paused' || ref.status === 'buffering-wait') {
      if (playerState.status === 'playing') {
        try {
          await boundPlayer.pause();
        } catch {
          // Ignore adapter pause errors before ready
        }
      }
      if (
        capabilities?.canSeek !== false &&
        (isNewRevision || forceImmediateSeek) &&
        Math.abs(playerState.currentTime - ref.positionSeconds) >= 0.3
      ) {
        try {
          await boundPlayer.seek(ref.positionSeconds);
        } catch {
          // Ignore seek errors on unready player
        }
      }
      return;
    }

    if (ref.status === 'playing') {
      if (playerState.status === 'paused' || playerState.status === 'ready') {
        try {
          await boundPlayer.play();
        } catch {
          // Autoplay gate handled by UI single-gesture unlocker
        }
      }

      if (forceImmediateSeek) {
        const target = pll.computeSnapTarget(ref, clockEstimate, Date.now());
        try {
          if (capabilities?.canSetPlaybackRate !== false) {
            await boundPlayer.setPlaybackRate(ref.playbackRate);
          }
          if (capabilities?.canSeek !== false) {
            await boundPlayer.seek(target);
          }
        } catch {
          // Ignore player errors
        }
        return;
      }

      if (!amHost && (isNewRevision || isNewMedia)) {
        const decision = pll.evaluate({
          reference: ref,
          localPositionSeconds: playerState.currentTime,
          localPlaybackRate: playerState.playbackRate,
          localNowMs: Date.now(),
          clockEstimate,
          canSetPlaybackRate: capabilities?.canSetPlaybackRate,
          canSeek: capabilities?.canSeek,
          localLiveLatencySeconds: playerState.liveEdgeLatencySeconds,
          alignLiveDelayToSlowest: snap.governance.alignLiveDelayToSlowest,
        });
        await applyPllDecision(decision);
      } else if (amHost && isNewRevision) {
        if (
          capabilities?.canSetPlaybackRate !== false &&
          Math.abs(playerState.playbackRate - ref.playbackRate) > 0.005
        ) {
          try {
            await boundPlayer.setPlaybackRate(ref.playbackRate);
          } catch {
            // Ignore
          }
        }
        if (
          capabilities?.canSeek !== false &&
          Math.abs(playerState.currentTime - ref.positionSeconds) >= 0.5
        ) {
          try {
            await boundPlayer.seek(ref.positionSeconds);
          } catch {
            // Ignore
          }
        }
      }
    }
  };

  const applyPllDecision = async (
    decision: ReturnType<PllSyncEngine['evaluate']>
  ): Promise<void> => {
    if (!boundPlayer) return;
    if (decision.shouldSeek && decision.seekTargetSeconds !== null) {
      try {
        if (decision.shouldChangeRate) {
          await boundPlayer.setPlaybackRate(decision.desiredPlaybackRate);
        }
        await boundPlayer.seek(decision.seekTargetSeconds);
      } catch {
        // Ignore transient seek failures
      }
    } else if (decision.shouldChangeRate) {
      try {
        await boundPlayer.setPlaybackRate(decision.desiredPlaybackRate);
      } catch {
        // Ignore players that do not support playbackRate changes
      }
    }
  };

  const broadcastPresence = async (leaving = false): Promise<void> => {
    if (!identity || !roomId) return;
    const participant: ParticipantState = {
      ...identityToParticipant(identity, getLocalRole(), joinedAtMs),
      isConnected: !leaving,
      isBuffering: lastReportedBuffering,
      driftMs: pll.getDiagnostics().driftMs,
      liveLatencySeconds: localPlaybackState?.liveEdgeLatencySeconds,
      isInVoice: localVoiceState.isInVoice,
      isSpeaking: localVoiceState.isSpeaking,
      isVoiceMuted: localVoiceState.isVoiceMuted,
    };

    const payload: PresenceBeaconPayload = { participant, leaving };
    await deps.transport.send({
      kind: 'presence-beacon',
      lamport: lamportCounter,
      reliability: 'reliable-ordered',
      payload,
    });
  };

  const handleWorkerTick = (tick: {
    readonly kind: string;
    readonly nowMs: number;
  }): void => {
    if (!identity || !roomId) return;
    const nowMs = tick.nowMs;

    if (
      tick.kind === 'presence-beacon' &&
      (connectionStatus === 'connected' ||
        connectionStatus === 'connecting' ||
        connectionStatus === 'reconnecting')
    ) {
      void broadcastPresence(false);
      return;
    }

    if (!snapshot) return;

    if (
      tick.kind === 'failover-watchdog' &&
      (connectionStatus === 'connected' ||
        connectionStatus === 'connecting' ||
        connectionStatus === 'reconnecting')
    ) {
      const amHost = snapshot.hostPeerId === identity.peerId;
      if (amHost && connectionStatus === 'connected') {
        // Host prunes silently disconnected peers after stale timeout
        let updated = snapshot;
        let changed = false;
        for (const p of snapshot.participants) {
          if (
            p.peerId !== identity.peerId &&
            p.isConnected &&
            nowMs - p.lastSeenAtMs > PARTICIPANT_STALE_MS
          ) {
            updated = markParticipantDisconnected(updated, p.peerId, nowMs);
            changed = true;
          }
        }
        const waitEval = evaluateBufferingWait(updated, bufferingSinceMs, nowMs);
        if (waitEval.snapshot !== updated) {
          if (waitEval.attribution) pushAttribution(waitEval.attribution);
          updated = waitEval.snapshot;
          changed = true;
        }
        if (changed) {
          commitSnapshot(updated, { broadcast: true });
        }
      } else if (!amHost) {
        const decision = failover.evaluate({
          snapshot,
          localPeerId: identity.peerId,
          nowMs,
        });
        if (decision.shouldClaim) {
          void executeHostFailoverClaim(decision.newEpoch, nowMs);
        }
      }
      return;
    }

    if (connectionStatus !== 'connected') return;
    const amHost = snapshot.hostPeerId === identity.peerId;

    if (tick.kind === 'host-heartbeat' && amHost) {
      let currentSnap = snapshot;
      if (boundPlayer && currentSnap.playback.status === 'playing') {
        const playerState = boundPlayer.getState();
        if (Number.isFinite(playerState.currentTime)) {
          currentSnap = {
            ...currentSnap,
            playback: {
              ...currentSnap.playback,
              positionSeconds: playerState.currentTime,
              referenceHostTimeMs: nowMs,
            },
          };
        }
      }

      const waitEval = evaluateBufferingWait(currentSnap, bufferingSinceMs, nowMs);
      if (waitEval.snapshot !== currentSnap) {
        if (waitEval.attribution) pushAttribution(waitEval.attribution);
        commitSnapshot(waitEval.snapshot, { broadcast: true });
      } else {
        snapshot = currentSnap;
      }

      const hb: HostHeartbeatPayload = {
        hostEpoch: snapshot.hostEpoch,
        lamport: snapshot.lamport.counter,
        hostNowMs: nowMs,
        playback: snapshot.playback,
      };
      void deps.transport.send({
        kind: 'host-heartbeat',
        lamport: snapshot.lamport.counter,
        reliability: 'unreliable-unordered',
        payload: hb,
      });
      return;
    }

    if (tick.kind === 'cristian-probe' && !amHost) {
      const probe = cristian.createProbe(nowMs);
      void deps.transport.send({
        kind: 'sync-probe',
        targetPeerId: snapshot.hostPeerId,
        lamport: lamportCounter,
        reliability: 'unreliable-unordered',
        payload: probe,
      });
      return;
    }

    if (tick.kind === 'pll-tick' && !amHost && boundPlayer) {
      const playerState = boundPlayer.getState();
      const capabilities = getBoundPlayerCapabilities();
      const decision = pll.evaluate({
        reference: snapshot.playback,
        localPositionSeconds: playerState.currentTime,
        localPlaybackRate: playerState.playbackRate,
        localNowMs: nowMs,
        clockEstimate: cristian.getEstimate(),
        canSetPlaybackRate: capabilities?.canSetPlaybackRate,
        canSeek: capabilities?.canSeek,
        localLiveLatencySeconds: playerState.liveEdgeLatencySeconds,
        alignLiveDelayToSlowest: snapshot.governance.alignLiveDelayToSlowest,
      });
      void applyPllDecision(decision);
      emitViewModel();
      return;
    }
  };

  const executeHostFailoverClaim = async (
    newEpoch: number,
    nowMs: number
  ): Promise<void> => {
    if (!snapshot || !identity) return;
    if (snapshot.hostPeerId === identity.peerId) return;
    if (claimingHostEpoch === newEpoch) return;

    claimingHostEpoch = newEpoch;
    try {
      const signed = await signAction({ type: 'claimHost', newEpoch });
      if (!snapshot || snapshot.hostPeerId === identity.peerId) return;
      const result = applyRoomAction(snapshot, signed, nowMs);
      if (!result.applied) return;

      rememberActionId(signed.actionId);
      actorLastLamport.set(signed.actorPeerId, signed.lamport);
      if (result.attribution) {
        pushAttribution(result.attribution);
      }
      hasReceivedLiveSnapshot = true;
      connectionStatus = 'connected';
      failover.recordHostHeartbeat(nowMs, newEpoch);
      cristian.reset();
      await deps.transport.send({
        kind: 'room-action',
        lamport: signed.lamport,
        reliability: 'reliable-ordered',
        payload: signed,
        signatureHex: signed.signatureHex,
      });
      commitSnapshot(result.snapshot, { broadcast: true });
    } finally {
      if (claimingHostEpoch === newEpoch) {
        claimingHostEpoch = null;
      }
    }
  };

  const handleIncomingEnvelope = async (envelope: TransportEnvelope): Promise<void> => {
    if (!identity || !roomId || envelope.roomId !== roomId) return;
    const nowMs = Date.now();

    switch (envelope.kind) {
      case 'sync-probe': {
        if (!snapshot || !isLocalHost()) return;
        const sender = snapshot.participants.find(
          (p) => p.peerId === envelope.senderPeerId
        );
        if (isPeerBanned(snapshot, envelope.senderPeerId, sender?.telegramUserId)) {
          return;
        }
        const probe = envelope.payload as CristianProbePayload;
        if (!probe || typeof probe.t1 !== 'number') return;
        const reply = cristian.createReply(probe, nowMs, Date.now());
        await deps.transport.send({
          kind: 'sync-reply',
          targetPeerId: envelope.senderPeerId,
          lamport: lamportCounter,
          reliability: 'unreliable-unordered',
          payload: reply,
        });
        break;
      }

      case 'sync-reply': {
        if (!snapshot || envelope.senderPeerId !== snapshot.hostPeerId) return;
        const reply = envelope.payload as CristianReplyPayload;
        if (!reply || typeof reply.t1 !== 'number') return;
        cristian.recordReply(reply, nowMs);
        emitViewModel();
        break;
      }

      case 'host-heartbeat': {
        const hb = envelope.payload as HostHeartbeatPayload;
        if (!hb || typeof hb.hostEpoch !== 'number' || !hb.playback) return;
        if (!snapshot || isLocalHost()) return;
        // Strictly accept heartbeats ONLY from the current authoritative Host;
        // never mutate hostPeerId or hostEpoch from an unsigned heartbeat.
        if (envelope.senderPeerId !== snapshot.hostPeerId) return;
        if (hb.hostEpoch !== snapshot.hostEpoch) return;

        failover.recordHostHeartbeat(nowMs, hb.hostEpoch);
        const updated: ReplicatedRoomSnapshot = {
          ...snapshot,
          playback:
            hb.playback.revision >= snapshot.playback.revision
              ? hb.playback
              : snapshot.playback,
        };
        snapshot = updated;
        void alignBoundPlayerToSnapshot(updated, false);
        emitViewModel();
        break;
      }

      case 'room-snapshot': {
        const incoming = envelope.payload as ReplicatedRoomSnapshot;
        if (
          !incoming ||
          incoming.roomId !== roomId ||
          typeof incoming.hostEpoch !== 'number' ||
          typeof incoming.hostPeerId !== 'string' ||
          !Array.isArray(incoming.participants)
        ) {
          return;
        }

        // Authorize snapshot sender BEFORE processing ban/kick/merge transitions
        const currentSnapshot = snapshot;
        if (!currentSnapshot) {
          // Initial join before Host is known: sender must be the claimed Host of the snapshot
          if (envelope.senderPeerId !== incoming.hostPeerId) return;
        } else if (isLocalHost()) {
          // Live Host never accepts unverified room-snapshots from other peers
          if (envelope.senderPeerId !== identity.peerId) return;
        } else if (envelope.senderPeerId === currentSnapshot.hostPeerId) {
          // Authoritative current Host (supports normal updates and voluntary Host handoff)
          if (incoming.hostEpoch < currentSnapshot.hostEpoch) return;
        } else {
          // Snapshot from a different peer claiming failover succession
          if (envelope.senderPeerId !== incoming.hostPeerId) return;
          if (incoming.hostEpoch <= currentSnapshot.hostEpoch) return;

          const existingSender = currentSnapshot.participants.find(
            (p) => p.peerId === envelope.senderPeerId
          );
          if (
            isPeerBanned(currentSnapshot, envelope.senderPeerId, existingSender?.telegramUserId)
          ) {
            return;
          }

          const currentHostEntry = currentSnapshot.participants.find(
            (p) => p.peerId === currentSnapshot.hostPeerId
          );
          const hostLeftInSnapshot = !currentHostEntry || !currentHostEntry.isConnected;
          const evalRes = failover.evaluate({
            snapshot: currentSnapshot,
            localPeerId: identity.peerId,
            nowMs,
          });
          const isInitialRejoinBeforeLiveHost =
            !hasReceivedLiveSnapshot &&
            (connectionStatus === 'connecting' || connectionStatus === 'reconnecting');

          if (!evalRes.isHostTimedOut && !hostLeftInSnapshot && !isInitialRejoinBeforeLiveHost) {
            return;
          }
          if (!isInitialRejoinBeforeLiveHost && !existingSender) {
            return;
          }
        }

        hasReceivedLiveSnapshot = true;

        if (isPeerBanned(incoming, identity.peerId, identity.telegramUserId)) {
          connectionStatus = 'banned';
          snapshot = incoming;
          clockWorker.stop();
          emitViewModel();
          return;
        }

        // Check if peer was kicked after having been connected
        const amInIncoming = incoming.participants.some(
          (p) => p.peerId === identity!.peerId
        );
        if (
          connectionStatus === 'connected' &&
          !isLocalHost() &&
          snapshot?.participants.some((p) => p.peerId === identity!.peerId) &&
          !amInIncoming &&
          incoming.lamport.counter > snapshot.lamport.counter
        ) {
          connectionStatus = 'kicked';
          snapshot = incoming;
          clockWorker.stop();
          emitViewModel();
          return;
        }

        // If room is locked or requires knock-to-join and we aren't admitted yet
        if (
          connectionStatus === 'connecting' &&
          !amInIncoming &&
          !knockedAccepted &&
          (incoming.governance.roomLocked || incoming.governance.knockToJoinEnabled)
        ) {
          snapshot = mergeSnapshots(snapshot, incoming);
          if (incoming.governance.roomLocked && !incoming.governance.knockToJoinEnabled) {
            connectionStatus = 'error';
            errorMessage = 'Room is locked by Host';
            emitViewModel();
            return;
          }
          connectionStatus = 'knocking';
          const knock: PendingKnockEntry = {
            peerId: identity.peerId,
            displayName: identity.displayName,
            avatarHue: identity.avatarHue,
            telegramUserId: identity.telegramUserId,
            requestedAtMs: nowMs,
          };
          await deps.transport.send({
            kind: 'peer-knock',
            targetPeerId: incoming.hostPeerId,
            lamport: lamportCounter,
            reliability: 'reliable-ordered',
            payload: knock,
          });
          emitViewModel();
          return;
        }

        const merged = mergeSnapshots(snapshot, incoming);
        if (
          merged.hostPeerId === envelope.senderPeerId ||
          merged.hostPeerId === incoming.hostPeerId
        ) {
          failover.recordHostHeartbeat(nowMs, merged.hostEpoch);
        }
        if (connectionStatus === 'connecting' || connectionStatus === 'reconnecting') {
          connectionStatus = 'connected';
          clockWorker.start(merged.hostPeerId === identity.peerId);
          void broadcastPresence(false);
        }
        commitSnapshot(merged, { broadcast: false });
        break;
      }

      case 'room-action': {
        if (!snapshot) return;
        const signedAction = envelope.payload as SignedRoomAction;
        if (
          !signedAction ||
          !signedAction.action ||
          typeof signedAction.actionId !== 'string' ||
          signedAction.actionId.length === 0 ||
          typeof signedAction.lamport !== 'number' ||
          !Number.isFinite(signedAction.lamport)
        ) {
          return;
        }

        // Replay protection: drop duplicate actionIds and non-monotonic per-actor Lamport values
        if (seenActionIds.has(signedAction.actionId)) return;
        const prevActorLamport = actorLastLamport.get(signedAction.actorPeerId);
        if (prevActorLamport !== undefined && signedAction.lamport <= prevActorLamport) {
          return;
        }

        const actor = snapshot.participants.find(
          (p) => p.peerId === signedAction.actorPeerId
        );
        if (!actor || isPeerBanned(snapshot, signedAction.actorPeerId, actor.telegramUserId)) {
          return;
        }

        const signatureValid = await verifyIncomingSignedAction(signedAction, snapshot);
        if (!signatureValid) return;

        // Re-check replay guards after async verification completes
        const latestSnapshot = snapshot;
        if (!latestSnapshot) return;
        if (seenActionIds.has(signedAction.actionId)) return;
        const latestActorLamport = actorLastLamport.get(signedAction.actorPeerId);
        if (latestActorLamport !== undefined && signedAction.lamport <= latestActorLamport) {
          return;
        }

        if (signedAction.action.type === 'claimHost') {
          // Live Host never abdicates to an incoming claimHost coup
          if (isLocalHost()) {
            return;
          }
          if (signedAction.action.newEpoch !== latestSnapshot.hostEpoch + 1) {
            return;
          }
          const currentHostEntry = latestSnapshot.participants.find(
            (p) => p.peerId === latestSnapshot.hostPeerId
          );
          const hostLeft = !currentHostEntry || !currentHostEntry.isConnected;
          const evalRes = failover.evaluate({
            snapshot: latestSnapshot,
            localPeerId: identity.peerId,
            nowMs,
          });
          if (!evalRes.isHostTimedOut && !hostLeft) {
            return;
          }
          const claimer = latestSnapshot.participants.find(
            (p) => p.peerId === signedAction.actorPeerId
          );
          if (
            !claimer ||
            !claimer.isConnected ||
            isPeerBanned(latestSnapshot, claimer.peerId, claimer.telegramUserId)
          ) {
            return;
          }

          const result = applyRoomAction(latestSnapshot, signedAction, nowMs);
          if (result.applied) {
            rememberActionId(signedAction.actionId);
            actorLastLamport.set(signedAction.actorPeerId, signedAction.lamport);
            if (result.attribution) pushAttribution(result.attribution);
            failover.recordHostHeartbeat(nowMs, result.snapshot.hostEpoch);
            commitSnapshot(result.snapshot, { broadcast: isLocalHost() });
          }
          return;
        }

        // All other room mutations are executed authoritatively by the Room Host
        if (isLocalHost()) {
          const result = applyRoomAction(latestSnapshot, signedAction, nowMs);
          if (result.applied) {
            rememberActionId(signedAction.actionId);
            actorLastLamport.set(signedAction.actorPeerId, signedAction.lamport);
            if (result.attribution) pushAttribution(result.attribution);
            commitSnapshot(result.snapshot, { broadcast: true });
          }
        }
        break;
      }

      case 'presence-beacon': {
        const beacon = envelope.payload as PresenceBeaconPayload;
        if (!beacon || !beacon.participant) return;
        if (!snapshot) return;

        // Cryptographically bind senderPeerId <-> participant.peerId <-> publicKeyHex
        const existingParticipant = snapshot.participants.find(
          (p) => p.peerId === envelope.senderPeerId
        );
        if (
          !isValidPresenceIdentity(
            envelope.senderPeerId,
            beacon.participant,
            existingParticipant
          )
        ) {
          return;
        }

        if (beacon.leaving) {
          const hostLeft = beacon.participant.peerId === snapshot.hostPeerId;
          const updated = markParticipantDisconnected(
            snapshot,
            beacon.participant.peerId,
            nowMs
          );
          if (hostLeft && !isLocalHost()) {
            failover.markHostDisconnected(nowMs);
            snapshot = updated;
            const decision = failover.evaluate({
              snapshot: updated,
              localPeerId: identity.peerId,
              nowMs,
              hostExplicitlyLeft: true,
            });
            if (decision.shouldClaim) {
              void executeHostFailoverClaim(decision.newEpoch, nowMs);
            } else {
              emitViewModel();
            }
          } else {
            commitSnapshot(updated, { broadcast: isLocalHost() });
          }
          return;
        }

        if (isLocalHost()) {
          if (
            isPeerBanned(
              snapshot,
              beacon.participant.peerId,
              beacon.participant.telegramUserId
            )
          ) {
            // Send snapshot containing ban entry so banned client transitions cleanly
            await deps.transport.send({
              kind: 'room-snapshot',
              targetPeerId: beacon.participant.peerId,
              lamport: snapshot.lamport.counter,
              reliability: 'reliable-ordered',
              payload: snapshot,
            });
            return;
          }

          const alreadyMember = snapshot.participants.some(
            (p) => p.peerId === beacon.participant.peerId
          );
          if (
            !alreadyMember &&
            !approvedKnockPeerIds.has(beacon.participant.peerId) &&
            (snapshot.governance.roomLocked || snapshot.governance.knockToJoinEnabled)
          ) {
            await deps.transport.send({
              kind: 'room-snapshot',
              targetPeerId: beacon.participant.peerId,
              lamport: snapshot.lamport.counter,
              reliability: 'reliable-ordered',
              payload: snapshot,
            });
            return;
          }

          const updated = upsertParticipant(snapshot, beacon.participant, nowMs);
          commitSnapshot(updated, { broadcast: true });
        } else {
          // Non-host tracks peer metadata locally for accurate failover candidate lists
          const updated = upsertParticipant(snapshot, beacon.participant, nowMs);
          snapshot = updated;
          emitViewModel();
        }
        break;
      }

      case 'peer-knock': {
        if (!snapshot || !isLocalHost()) return;
        const knock = envelope.payload as PendingKnockEntry;
        if (!knock || !knock.peerId || knock.peerId !== envelope.senderPeerId) return;
        if (isPeerBanned(snapshot, knock.peerId, knock.telegramUserId)) {
          await deps.transport.send({
            kind: 'peer-knock-decision',
            targetPeerId: knock.peerId,
            lamport: snapshot.lamport.counter,
            reliability: 'reliable-ordered',
            payload: {
              targetPeerId: knock.peerId,
              approved: false,
              reason: 'Banned from room',
            } satisfies KnockDecisionPayload,
          });
          return;
        }
        const updated = addPendingKnock(snapshot, knock);
        commitSnapshot(updated, { broadcast: true });
        break;
      }

      case 'peer-knock-decision': {
        if (!snapshot || envelope.senderPeerId !== snapshot.hostPeerId) return;
        const decision = envelope.payload as KnockDecisionPayload;
        if (!decision || decision.targetPeerId !== identity.peerId) return;
        if (decision.approved) {
          knockedAccepted = true;
          connectionStatus = 'connected';
          clockWorker.start(false);
          await broadcastPresence(false);
          emitViewModel();
        } else {
          connectionStatus = 'kicked';
          errorMessage = decision.reason ?? 'Join request declined';
          emitViewModel();
        }
        break;
      }

      case 'chat-message': {
        if (!snapshot) return;
        const msg = envelope.payload as RoomChatMessage;
        if (!msg || typeof msg.text !== 'string') return;
        const sender = snapshot.participants.find(
          (p) => p.peerId === envelope.senderPeerId
        );
        if (isPeerBanned(snapshot, envelope.senderPeerId, sender?.telegramUserId)) {
          return;
        }
        const authoritativeRole: ParticipantRole =
          getParticipantRole(snapshot, envelope.senderPeerId) ?? 'viewer';
        const slowModeMs = snapshot.governance.slowModeSeconds * 1000;
        if (authoritativeRole === 'viewer' && slowModeMs > 0) {
          const prevChatAt = peerLastChatAtMs.get(envelope.senderPeerId) ?? 0;
          if (nowMs - prevChatAt < slowModeMs) {
            return;
          }
          peerLastChatAtMs.set(envelope.senderPeerId, nowMs);
        }
        const trimmedText = msg.text.trim().slice(0, 2000);
        if (!trimmedText) return;
        const normalized: RoomChatMessage = {
          ...msg,
          senderPeerId: envelope.senderPeerId,
          senderName: sender?.displayName ?? msg.senderName,
          senderHue: sender?.avatarHue ?? msg.senderHue,
          senderRole: authoritativeRole,
          isSystem: false,
          text: trimmedText,
          transport:
            envelope.transport === 'nostr-e2ee'
              ? 'nostr-e2ee'
              : envelope.transport === 'matrix-optional'
                ? 'matrix-optional'
                : 'webrtc-dc',
        };
        const updated = appendChatMessage(snapshot, normalized);
        snapshot = updated;
        void persistSnapshot(updated);
        emitViewModel();
        break;
      }

      case 'reaction': {
        if (!snapshot) return;
        const reaction = envelope.payload as ReactionEvent;
        if (!reaction || !reaction.kind) return;
        const sender = snapshot.participants.find(
          (p) => p.peerId === envelope.senderPeerId
        );
        if (isPeerBanned(snapshot, envelope.senderPeerId, sender?.telegramUserId)) {
          return;
        }
        const cooldownMs = snapshot.governance.reactionCooldownMs;
        if (cooldownMs > 0) {
          const prevReactionAt = peerLastReactionAtMs.get(envelope.senderPeerId) ?? 0;
          if (nowMs - prevReactionAt < cooldownMs) {
            return;
          }
          peerLastReactionAtMs.set(envelope.senderPeerId, nowMs);
        }
        const normalizedReaction: ReactionEvent = {
          ...reaction,
          senderPeerId: envelope.senderPeerId,
          senderName: sender?.displayName ?? reaction.senderName,
        };
        recentReactions.unshift(normalizedReaction);
        if (recentReactions.length > MAX_REACTIONS) {
          recentReactions.length = MAX_REACTIONS;
        }
        emitViewModel();
        break;
      }

      case 'voice-activity': {
        if (!snapshot) return;
        const sender = snapshot.participants.find(
          (p) => p.peerId === envelope.senderPeerId
        );
        if (isPeerBanned(snapshot, envelope.senderPeerId, sender?.telegramUserId)) {
          return;
        }
        const voice = envelope.payload as VoiceActivityPayload;
        if (!voice) return;
        const updatedParticipants = snapshot.participants.map((p) =>
          p.peerId === envelope.senderPeerId
            ? {
                ...p,
                isInVoice: voice.isInVoice,
                isSpeaking: voice.isSpeaking,
                isVoiceMuted: voice.isVoiceMuted,
                lastSeenAtMs: nowMs,
              }
            : p
        );
        snapshot = { ...snapshot, participants: updatedParticipants };
        emitViewModel();
        break;
      }

      case 'subtitle-share': {
        if (!snapshot || !isLocalHost()) return;
        const track = envelope.payload as ReplicatedRoomSnapshot['sharedSubtitles'][number];
        if (!track || !track.id) return;
        const sender = snapshot.participants.find(
          (p) => p.peerId === envelope.senderPeerId
        );
        if (isPeerBanned(snapshot, envelope.senderPeerId, sender?.telegramUserId)) {
          return;
        }
        const permission = canPerformAction(snapshot, envelope.senderPeerId, {
          type: 'shareSubtitle',
          track,
        });
        if (!permission.allowed) {
          return;
        }
        const sanitizedTrack = {
          ...track,
          addedByPeerId: envelope.senderPeerId,
        };
        const signed = await signAction({ type: 'shareSubtitle', track: sanitizedTrack });
        const result = applyRoomAction(snapshot, signed, nowMs);
        if (result.applied) {
          commitSnapshot(result.snapshot, { broadcast: true });
        }
        break;
      }
    }
  };

  // Wire subscriptions once
  const unsubTick = clockWorker.onTick(handleWorkerTick);
  const unsubEnvelope = deps.transport.onEnvelope((env) => {
    void handleIncomingEnvelope(env);
  });
  const unsubHealth = deps.transport.onHealthChange((summary) => {
    transportHealth = summary;
    emitViewModel();
  });
  const unsubPeerJoin = deps.transport.onPeerJoin((peerId) => {
    if (isLocalHost() && snapshot) {
      // Push authoritative snapshot immediately to newly discovered peer
      void deps.transport.send({
        kind: 'room-snapshot',
        targetPeerId: peerId,
        lamport: snapshot.lamport.counter,
        reliability: 'reliable-ordered',
        payload: snapshot,
      });
    } else if (roomId && identity && connectionStatus !== 'idle') {
      void broadcastPresence(false);
    }
  });
  const unsubPeerLeave = deps.transport.onPeerLeave((peerId) => {
    if (!snapshot || !identity) return;
    const nowMs = Date.now();
    const hostLeft = peerId === snapshot.hostPeerId;
    const updated = markParticipantDisconnected(snapshot, peerId, nowMs);
    if (hostLeft && !isLocalHost()) {
      failover.markHostDisconnected(nowMs);
      snapshot = updated;
      const decision = failover.evaluate({
        snapshot: updated,
        localPeerId: identity.peerId,
        nowMs,
        hostExplicitlyLeft: true,
      });
      if (decision.shouldClaim) {
        void executeHostFailoverClaim(decision.newEpoch, nowMs);
      } else {
        emitViewModel();
      }
    } else if (isLocalHost()) {
      commitSnapshot(updated, { broadcast: true });
    } else {
      snapshot = updated;
      emitViewModel();
    }
  });
  const unsubStreamChat = deps.transport.onStreamChatMessage((msg) => {
    streamChat.push(msg);
    if (streamChat.length > MAX_STREAM_CHAT) {
      streamChat.splice(0, streamChat.length - MAX_STREAM_CHAT);
    }
    emitViewModel();
  });

  const controller: RoomSessionController = {
    async createRoom(
      options: CreateRoomOptions = {}
    ): Promise<{ readonly roomId: string; readonly roomSecret: string }> {
      await controller.leaveRoom();

      const me = await deps.platform.getIdentity();
      identity = me;
      joinedAtMs = Date.now();
      const newRoomId = options.roomId?.trim() || generateSafeRoomId();
      const newSecret = options.roomSecret?.trim() || generateSafeRoomSecret();

      roomId = newRoomId;
      roomSecret = newSecret;
      connectionStatus = 'connecting';
      errorMessage = undefined;
      knockedAccepted = true;
      emitViewModel();

      await deps.transport.connect({
        roomId: newRoomId,
        roomSecret: newSecret,
        localPeerId: me.peerId,
        isHost: true,
        telegramInitDataRaw: me.telegramInitDataRaw,
        networkConfig: deps.getNetworkConfig(),
      });

      const hostParticipant = identityToParticipant(me, 'host', joinedAtMs);
      const initial = createInitialSnapshot({
        roomId: newRoomId,
        host: hostParticipant,
        governancePreset: options.governancePreset ?? 'cinema',
        initialMedia: options.initialMedia ?? null,
        nowMs: joinedAtMs,
      });

      failover.reset(joinedAtMs);
      cristian.reset();
      pll.resetCooldown();
      hasReceivedLiveSnapshot = true;
      connectionStatus = 'connected';
      clockWorker.start(true);
      commitSnapshot(initial, { broadcast: true });

      return { roomId: newRoomId, roomSecret: newSecret };
    },

    async joinRoom(targetRoomId: string, targetSecret: string): Promise<void> {
      await controller.leaveRoom();

      const me = await deps.platform.getIdentity();
      identity = me;
      joinedAtMs = Date.now();
      roomId = targetRoomId.trim();
      roomSecret = targetSecret.trim();
      connectionStatus = 'connecting';
      errorMessage = undefined;
      knockedAccepted = false;
      hasReceivedLiveSnapshot = false;
      emitViewModel();

      const cached = await loadSnapshot(roomId);
      if (cached) {
        if (
          !isPeerBanned(cached, me.peerId, me.telegramUserId) &&
          cached.participants.some((p) => p.peerId === me.peerId)
        ) {
          // Mark self connected locally so failover watchdog never deadlocks on a stale cached disconnect
          snapshot = {
            ...cached,
            participants: cached.participants.map((p) =>
              p.peerId === me.peerId
                ? { ...p, isConnected: true, lastSeenAtMs: joinedAtMs }
                : p
            ),
          };
        } else {
          snapshot = cached;
        }
      }

      failover.reset(joinedAtMs);
      cristian.reset();
      pll.resetCooldown();

      await deps.transport.connect({
        roomId,
        roomSecret,
        localPeerId: me.peerId,
        isHost: false,
        telegramInitDataRaw: me.telegramInitDataRaw,
        networkConfig: deps.getNetworkConfig(),
      });

      await broadcastPresence(false);
      // If cached snapshot exists from a prior session, mark connected and let failover/host sync converge
      if (snapshot && snapshot.hostPeerId === me.peerId) {
        connectionStatus = 'connected';
        clockWorker.start(true);
        deps.transport.updateRole(true);
      } else {
        // Start failover watchdog & probes once connected or snapshot received
        clockWorker.start(false);
      }
      emitViewModel();
    },

    async leaveRoom(): Promise<void> {
      if (roomId && identity && connectionStatus === 'connected') {
        try {
          await broadcastPresence(true);
        } catch {
          // Ignore send errors on teardown
        }
      }
      clockWorker.stop();
      await deps.transport.disconnect();
      roomId = null;
      roomSecret = null;
      snapshot = null;
      connectionStatus = 'idle';
      errorMessage = undefined;
      lastAppliedPlaybackRevision = 0;
      lastLoadedMediaKey = '';
      lastReportedBuffering = false;
      hasReceivedLiveSnapshot = false;
      claimingHostEpoch = null;
      bufferingSinceMs.clear();
      approvedKnockPeerIds.clear();
      seenActionIds.clear();
      actorLastLamport.clear();
      peerLastChatAtMs.clear();
      peerLastReactionAtMs.clear();
      recentAttributions.length = 0;
      recentReactions.length = 0;
      streamChat.length = 0;
      cristian.reset();
      pll.resetCooldown();
      failover.reset();
      emitViewModel();
    },

    async dispatchAction(action: RoomActionPayload): Promise<void> {
      if (!snapshot || !identity) return;

      const permission = canPerformAction(snapshot, identity.peerId, action);
      if (!permission.allowed) {
        return;
      }

      const signed = await signAction(action);

      if (action.type === 'approveKnock' && isLocalHost()) {
        if (action.approved) {
          approvedKnockPeerIds.add(action.targetPeerId);
        }
        await deps.transport.send({
          kind: 'peer-knock-decision',
          targetPeerId: action.targetPeerId,
          lamport: lamportCounter,
          reliability: 'reliable-ordered',
          payload: {
            targetPeerId: action.targetPeerId,
            approved: action.approved,
          } satisfies KnockDecisionPayload,
        });
      }

      if (isLocalHost() || action.type === 'claimHost') {
        const result = applyRoomAction(snapshot, signed, Date.now());
        if (result.applied) {
          if (result.attribution) pushAttribution(result.attribution);
          commitSnapshot(result.snapshot, { broadcast: true });
        }
        return;
      }

      await deps.transport.send({
        kind: 'room-action',
        targetPeerId: snapshot.hostPeerId,
        lamport: signed.lamport,
        reliability: 'reliable-ordered',
        payload: signed,
        signatureHex: signed.signatureHex,
      });
    },

    async sendChatMessage(text: string): Promise<void> {
      const trimmed = text.trim();
      if (!trimmed || !snapshot || !identity) return;

      const nowMs = Date.now();
      const role = getLocalRole();
      const slowModeMs = snapshot.governance.slowModeSeconds * 1000;
      if (
        role === 'viewer' &&
        slowModeMs > 0 &&
        nowMs - lastChatSentAtMs < slowModeMs
      ) {
        return;
      }
      lastChatSentAtMs = nowMs;

      const message: RoomChatMessage = {
        id: generateMessageId(),
        senderPeerId: identity.peerId,
        senderName: identity.displayName,
        senderHue: identity.avatarHue,
        senderRole: role,
        text: trimmed.slice(0, 2000),
        sentAtMs: nowMs,
        transport: 'local',
      };

      const updated = appendChatMessage(snapshot, message);
      snapshot = updated;
      void persistSnapshot(updated);
      emitViewModel();

      await deps.transport.send({
        kind: 'chat-message',
        lamport: lamportCounter,
        reliability: 'reliable-ordered',
        payload: message,
      });
    },

    async sendReaction(kind: ReactionKind): Promise<void> {
      if (!snapshot || !identity) return;
      const nowMs = Date.now();
      const cooldownMs = snapshot.governance.reactionCooldownMs;
      if (cooldownMs > 0 && nowMs - lastReactionSentAtMs < cooldownMs) {
        return;
      }
      lastReactionSentAtMs = nowMs;

      const reaction: ReactionEvent = {
        id: generateMessageId(),
        senderPeerId: identity.peerId,
        senderName: identity.displayName,
        kind,
        sentAtMs: nowMs,
      };
      recentReactions.unshift(reaction);
      if (recentReactions.length > MAX_REACTIONS) {
        recentReactions.length = MAX_REACTIONS;
      }
      emitViewModel();

      await deps.transport.send({
        kind: 'reaction',
        lamport: lamportCounter,
        reliability: 'unreliable-unordered',
        payload: reaction,
      });
    },

    async snapToHost(): Promise<void> {
      if (!snapshot || !boundPlayer) return;
      await alignBoundPlayerToSnapshot(snapshot, true);
      emitViewModel();
    },

    setAudioOffsetMs(offsetMs: number): void {
      pll.setAudioOffsetMs(offsetMs);
      if (snapshot && boundPlayer && !isLocalHost()) {
        const playerState = boundPlayer.getState();
        const capabilities = getBoundPlayerCapabilities();
        pll.evaluate({
          reference: snapshot.playback,
          localPositionSeconds: playerState.currentTime,
          localPlaybackRate: playerState.playbackRate,
          localNowMs: Date.now(),
          clockEstimate: cristian.getEstimate(),
          canSetPlaybackRate: capabilities?.canSetPlaybackRate,
          canSeek: capabilities?.canSeek,
          localLiveLatencySeconds: playerState.liveEdgeLatencySeconds,
          alignLiveDelayToSlowest: snapshot.governance.alignLiveDelayToSlowest,
        });
      }
      emitViewModel();
    },

    setDriftStrictness(strictness: DriftStrictness): void {
      pll.setStrictness(strictness);
      emitViewModel();
    },

    reportLocalPlaybackState(state: ProviderPlaybackState): void {
      localPlaybackState = state;
      const nowBuffering = state.status === 'buffering';
      const bufferingChanged = nowBuffering !== lastReportedBuffering;
      lastReportedBuffering = nowBuffering;

      if (snapshot && identity && bufferingChanged) {
        void controller.dispatchAction({
          type: 'reportBuffering',
          isBuffering: nowBuffering,
          liveLatencySeconds: state.liveEdgeLatencySeconds,
        });
      }

      if (snapshot && identity && !isLocalHost() && snapshot.playback.status === 'playing') {
        // Refresh diagnostics drift readout without mutating seek cooldown aggressively
        const target = projectTargetPositionSeconds(
          snapshot.playback,
          cristian.getEstimate(),
          Date.now(),
          pll.getAudioOffsetMs()
        );
        const driftMs = Math.round((state.currentTime - target) * 1000);
        const me = snapshot.participants.find((p) => p.peerId === identity!.peerId);
        if (me && me.driftMs !== driftMs) {
          snapshot = {
            ...snapshot,
            participants: snapshot.participants.map((p) =>
              p.peerId === identity!.peerId ? { ...p, driftMs } : p
            ),
          };
        }
      }
    },

    reportLocalVoiceState(
      isInVoice: boolean,
      isSpeaking: boolean,
      isMuted: boolean
    ): void {
      localVoiceState = { isInVoice, isSpeaking, isVoiceMuted: isMuted };
      if (snapshot && identity) {
        snapshot = {
          ...snapshot,
          participants: snapshot.participants.map((p) =>
            p.peerId === identity!.peerId
              ? { ...p, isInVoice, isSpeaking, isVoiceMuted: isMuted }
              : p
          ),
        };
        emitViewModel();
        void deps.transport.send({
          kind: 'voice-activity',
          lamport: lamportCounter,
          reliability: 'unreliable-unordered',
          payload: localVoiceState satisfies VoiceActivityPayload,
        });
      }
    },

    bindMediaPlayer(player: BindableMediaPlayer | null): void {
      boundPlayer = player;
      if (player && snapshot) {
        void alignBoundPlayerToSnapshot(snapshot, true);
      }
    },

    getViewModel(): RoomSessionViewModel {
      return buildViewModel();
    },

    subscribe(cb: (vm: RoomSessionViewModel) => void): () => void {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    destroy(): void {
      unsubTick();
      unsubEnvelope();
      unsubHealth();
      unsubPeerJoin();
      unsubPeerLeave();
      unsubStreamChat();
      clockWorker.destroy();
      listeners.clear();
      boundPlayer = null;
    },
  };

  return controller;
}
