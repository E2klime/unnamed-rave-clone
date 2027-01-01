import {
  createPlatformBridge,
  createRoomInvite,
  encodeStartAppParam,
  kadrStorage,
  parseInviteLink,
  type CreatePlatformBridgeOptions,
  type KadrStorage,
  type PeerIdentity,
  type PlatformBridge,
  type RecentRoomRecord,
  type RoomInvitePayload,
  type RoomShareLinks,
} from '../platform';
import type { ParsedMediaRef } from '../providers/types';
import type { GovernancePreset } from '../sync/types';
import { usePreferencesStore } from './preferences-store';
import { createAppRouter, type AppRouter } from './router';

export interface AppBootstrapOptions extends CreatePlatformBridgeOptions {
  readonly bridge?: PlatformBridge;
}

export interface AppBootstrapContext {
  readonly bridge: PlatformBridge;
  readonly router: AppRouter;
  readonly storage: KadrStorage;
  readonly identity: PeerIdentity;
  readonly initialRecentRooms: readonly RecentRoomRecord[];
  dispose(): void;
}

export interface OpenNewRoomOptions {
  readonly governancePreset?: GovernancePreset;
  readonly initialMedia?: ParsedMediaRef;
  readonly title?: string;
  readonly navigate?: boolean;
  readonly replaceHistory?: boolean;
}

export interface JoinRoomOptions {
  readonly title?: string;
  readonly providerId?: string;
  readonly thumbnailUrl?: string;
  readonly navigate?: boolean;
  readonly replaceHistory?: boolean;
}

export interface OpenedRoomDescriptor {
  readonly invite: RoomInvitePayload;
  readonly shareLinks: RoomShareLinks;
  readonly isNewRoom: boolean;
  readonly governancePreset?: GovernancePreset;
  readonly initialMedia?: ParsedMediaRef;
}

/**
 * Bootstrap platform bridge, persistent Ed25519 identity, IndexedDB preferences,
 * SPA/TMA router, and recent rooms before mounting the UI root.
 */
export async function bootstrapApp(
  options: AppBootstrapOptions = {}
): Promise<AppBootstrapContext> {
  const storage = options.storage ?? kadrStorage;
  const bridge = options.bridge ?? createPlatformBridge({ ...options, storage });

  await bridge.init();

  const [identity, , initialRecentRooms] = await Promise.all([
    bridge.getIdentity(),
    usePreferencesStore.getState().hydrateFromStorage(storage),
    storage.listRecentRooms(),
  ]);

  const router = createAppRouter(bridge);

  return {
    bridge,
    router,
    storage,
    identity,
    initialRecentRooms,
    dispose(): void {
      router.destroy();
      bridge.destroy();
    },
  };
}

/**
 * Build Web + Telegram invite links using user's configured bot/app short names.
 */
export function buildShareLinksForPreferences(
  bridge: PlatformBridge,
  invite: RoomInvitePayload
): RoomShareLinks {
  const { tmaBotUsername, tmaAppShortName } = usePreferencesStore.getState();
  return bridge.buildShareLinks(invite, {
    tmaBot: tmaBotUsername,
    tmaApp: tmaAppShortName,
  });
}

/**
 * Create a new encrypted room invite, persist it in recent rooms, and navigate to `/r/:id#k=...`.
 */
export async function openNewRoom(
  ctx: Pick<AppBootstrapContext, 'bridge' | 'router' | 'storage'>,
  options: OpenNewRoomOptions = {}
): Promise<OpenedRoomDescriptor> {
  const invite = createRoomInvite();
  const shareLinks = buildShareLinksForPreferences(ctx.bridge, invite);

  await ctx.storage.upsertRecentRoom({
    roomId: invite.roomId,
    roomSecret: invite.roomSecret,
    title: options.title ?? options.initialMedia?.title,
    providerId: options.initialMedia?.providerId,
    thumbnailUrl: options.initialMedia?.thumbnailUrl,
    lastJoinedAt: Date.now(),
    participantCount: 1,
    isHost: true,
  });

  if (options.navigate !== false) {
    ctx.router.navigateToRoom(invite, {
      isNewRoom: true,
      replace: options.replaceHistory,
    });
  }

  return {
    invite,
    shareLinks,
    isNewRoom: true,
    governancePreset: options.governancePreset,
    initialMedia: options.initialMedia,
  };
}

/**
 * Join an existing room from a Web invite URL, Telegram TMA invite URL,
 * raw `startapp` payload, or structured `RoomInvitePayload`.
 */
export async function joinExistingRoom(
  ctx: Pick<AppBootstrapContext, 'bridge' | 'router' | 'storage'>,
  inviteOrLink: string | RoomInvitePayload,
  options: JoinRoomOptions = {}
): Promise<OpenedRoomDescriptor | null> {
  let invite: RoomInvitePayload | null;
  if (typeof inviteOrLink === 'string') {
    invite = parseInviteLink(inviteOrLink);
  } else {
    try {
      encodeStartAppParam(inviteOrLink);
      invite = inviteOrLink;
    } catch {
      invite = null;
    }
  }

  if (!invite) {
    return null;
  }

  const shareLinks = buildShareLinksForPreferences(ctx.bridge, invite);
  const existingRooms = await ctx.storage.listRecentRooms();
  const previous = existingRooms.find((r) => r.roomId === invite.roomId);

  await ctx.storage.upsertRecentRoom({
    roomId: invite.roomId,
    roomSecret: invite.roomSecret,
    title: options.title ?? previous?.title,
    providerId: options.providerId ?? previous?.providerId,
    thumbnailUrl: options.thumbnailUrl ?? previous?.thumbnailUrl,
    lastJoinedAt: Date.now(),
    participantCount: previous?.participantCount,
    isHost: previous?.isHost ?? false,
  });

  if (options.navigate !== false) {
    ctx.router.navigateToRoom(invite, {
      isNewRoom: false,
      replace: options.replaceHistory,
    });
  }

  return {
    invite,
    shareLinks,
    isNewRoom: false,
  };
}

/**
 * Update metadata for a room in `recent_rooms` as media or participant count changes.
 */
export async function updateRecentRoomMetadata(
  storage: KadrStorage,
  invite: RoomInvitePayload,
  patch: Partial<Omit<RecentRoomRecord, 'roomId' | 'roomSecret'>>
): Promise<void> {
  const existingRooms = await storage.listRecentRooms();
  const previous = existingRooms.find((r) => r.roomId === invite.roomId);
  await storage.upsertRecentRoom({
    roomId: invite.roomId,
    roomSecret: invite.roomSecret,
    title: patch.title ?? previous?.title,
    providerId: patch.providerId ?? previous?.providerId,
    thumbnailUrl: patch.thumbnailUrl ?? previous?.thumbnailUrl,
    participantCount: patch.participantCount ?? previous?.participantCount,
    isHost: patch.isHost ?? previous?.isHost,
    lastJoinedAt: patch.lastJoinedAt ?? Date.now(),
  });
}
