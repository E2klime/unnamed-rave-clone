import type { ParsedMediaRef } from '../providers/types';
import type { ReplicatedRoomSnapshot } from '../sync/types';

/**
 * Typed IndexedDB persistence layer (`kadr_db_v1`) with graceful in-memory
 * fallback for restricted WebViews, private browsing, or SSR/test contexts.
 */

export const KADR_DB_NAME = 'kadr_db_v1';
export const KADR_DB_VERSION = 1;

export type StoreName =
  | 'identity'
  | 'room_snapshots'
  | 'recent_rooms'
  | 'watch_history'
  | 'device_preferences';

export interface StoredTelegramUserBinding {
  readonly id: number;
  readonly firstName: string;
  readonly lastName?: string;
  readonly username?: string;
  readonly photoUrl?: string;
  readonly languageCode?: string;
}

export interface StoredIdentityRecord {
  readonly id: 'local';
  readonly peerId: string;
  readonly publicKeyHex: string;
  readonly privateKeyHex: string;
  readonly displayName: string;
  readonly avatarHue: number;
  readonly initials: string;
  readonly telegramUser?: StoredTelegramUserBinding;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface RoomSnapshotRecord<T = ReplicatedRoomSnapshot> {
  readonly roomId: string;
  readonly lamportCounter: number;
  readonly updatedAt: number;
  readonly snapshot: T;
}

export interface RecentRoomRecord {
  readonly roomId: string;
  readonly roomSecret: string;
  readonly title?: string;
  readonly providerId?: string;
  readonly thumbnailUrl?: string;
  readonly lastJoinedAt: number;
  readonly participantCount?: number;
  readonly isHost?: boolean;
}

export interface StoredWatchHistoryEntry {
  readonly id: string;
  readonly roomId: string;
  readonly media: ParsedMediaRef;
  readonly playedAtMs: number;
  readonly addedByName: string;
}

export interface StoredDevicePreferencesRecord<T = Record<string, unknown>> {
  readonly id: 'local';
  readonly updatedAt: number;
  readonly preferences: T;
}

const ALL_STORES: ReadonlyArray<{ name: StoreName; keyPath: string }> = [
  { name: 'identity', keyPath: 'id' },
  { name: 'room_snapshots', keyPath: 'roomId' },
  { name: 'recent_rooms', keyPath: 'roomId' },
  { name: 'watch_history', keyPath: 'id' },
  { name: 'device_preferences', keyPath: 'id' },
];

const MAX_RECENT_ROOMS = 30;
const MAX_WATCH_HISTORY = 500;

function formatDuration(seconds?: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  return hrs > 0 ? `${String(hrs).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
}

function escapeMarkdownCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/**
 * Serialize watch history entries to pretty-printed JSON.
 */
export function serializeWatchHistoryToJson(entries: readonly StoredWatchHistoryEntry[]): string {
  return JSON.stringify(
    {
      schema: 'kadr.watch_history.v1',
      exportedAt: new Date().toISOString(),
      count: entries.length,
      entries,
    },
    null,
    2
  );
}

/**
 * Serialize watch history entries to a clean Markdown table document.
 */
export function serializeWatchHistoryToMarkdown(
  entries: readonly StoredWatchHistoryEntry[]
): string {
  const lines: string[] = [
    '# Kadr Watch History',
    '',
    `Exported: ${new Date().toISOString()}`,
    `Items: ${entries.length}`,
    '',
  ];

  if (entries.length === 0) {
    lines.push('_No watch history recorded._');
    return lines.join('\n');
  }

  lines.push('| Played At (UTC) | Title | Provider | Duration | Added By | Room |');
  lines.push('| --- | --- | --- | --- | --- | --- |');

  for (const item of entries) {
    const timestamp =
      new Date(item.playedAtMs).toISOString().replace('T', ' ').slice(0, 19) + 'Z';
    const displayTitle = item.media.title || item.media.canonicalUrl || item.media.sourceId;
    const safeTitle = escapeMarkdownCell(displayTitle);
    const titleCell = item.media.canonicalUrl
      ? `[${safeTitle}](${item.media.canonicalUrl})`
      : safeTitle;
    const providerCell = escapeMarkdownCell(item.media.providerId);
    const durationCell = formatDuration(item.media.durationSeconds);
    const addedByCell = escapeMarkdownCell(item.addedByName || '-');
    const roomCell = escapeMarkdownCell(item.roomId);
    lines.push(
      `| ${timestamp} | ${titleCell} | ${providerCell} | ${durationCell} | ${addedByCell} | ${roomCell} |`
    );
  }

  return lines.join('\n');
}

function cloneValue<T>(value: T): T {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      // Fall through to JSON clone
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export class KadrStorage {
  private readonly dbName: string;
  private db: IDBDatabase | null = null;
  private openPromise: Promise<IDBDatabase | null> | null = null;
  private useMemoryFallback = false;

  private readonly memoryStores: Record<StoreName, Map<string, unknown>> = {
    identity: new Map(),
    room_snapshots: new Map(),
    recent_rooms: new Map(),
    watch_history: new Map(),
    device_preferences: new Map(),
  };

  constructor(dbName: string = KADR_DB_NAME) {
    this.dbName = dbName;
  }

  isUsingMemoryFallback(): boolean {
    return this.useMemoryFallback;
  }

  private hasIndexedDB(): boolean {
    try {
      return typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB !== null;
    } catch {
      return false;
    }
  }

  private async ensureDb(): Promise<IDBDatabase | null> {
    if (this.useMemoryFallback) {
      return null;
    }
    if (this.db) {
      return this.db;
    }
    if (this.openPromise) {
      return this.openPromise;
    }
    if (!this.hasIndexedDB()) {
      this.useMemoryFallback = true;
      return null;
    }

    this.openPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const request = globalThis.indexedDB.open(this.dbName, KADR_DB_VERSION);

        request.onupgradeneeded = () => {
          const db = request.result;
          for (const store of ALL_STORES) {
            if (!db.objectStoreNames.contains(store.name)) {
              db.createObjectStore(store.name, { keyPath: store.keyPath });
            }
          }
        };

        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            this.db = null;
            this.openPromise = null;
          };
          this.db = db;
          resolve(db);
        };

        request.onerror = () => {
          this.useMemoryFallback = true;
          this.openPromise = null;
          resolve(null);
        };

        request.onblocked = () => {
          this.useMemoryFallback = true;
          this.openPromise = null;
          resolve(null);
        };
      } catch {
        this.useMemoryFallback = true;
        this.openPromise = null;
        resolve(null);
      }
    });

    return this.openPromise;
  }

  private async getRecord<T>(storeName: StoreName, key: string): Promise<T | null> {
    const db = await this.ensureDb();
    if (!db) {
      const value = this.memoryStores[storeName].get(key);
      return value !== undefined ? cloneValue(value as T) : null;
    }

    return new Promise<T | null>((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
        req.onerror = () => {
          const fallback = this.memoryStores[storeName].get(key);
          resolve(fallback !== undefined ? cloneValue(fallback as T) : null);
        };
      } catch {
        this.useMemoryFallback = true;
        const fallback = this.memoryStores[storeName].get(key);
        resolve(fallback !== undefined ? cloneValue(fallback as T) : null);
      }
    });
  }

  private async putRecord<T extends Record<string, unknown>>(
    storeName: StoreName,
    key: string,
    record: T
  ): Promise<void> {
    const cloned = cloneValue(record);
    this.memoryStores[storeName].set(key, cloned);

    const db = await this.ensureDb();
    if (!db) {
      return;
    }

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(cloned);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        this.useMemoryFallback = true;
        resolve();
      }
    });
  }

  private async deleteRecord(storeName: StoreName, key: string): Promise<void> {
    this.memoryStores[storeName].delete(key);

    const db = await this.ensureDb();
    if (!db) {
      return;
    }

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        this.useMemoryFallback = true;
        resolve();
      }
    });
  }

  private async getAllRecords<T>(storeName: StoreName): Promise<T[]> {
    const db = await this.ensureDb();
    if (!db) {
      return Array.from(this.memoryStores[storeName].values()).map((v) => cloneValue(v as T));
    }

    return new Promise<T[]>((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve((req.result as T[] | undefined) ?? []);
        req.onerror = () =>
          resolve(Array.from(this.memoryStores[storeName].values()).map((v) => cloneValue(v as T)));
      } catch {
        this.useMemoryFallback = true;
        resolve(Array.from(this.memoryStores[storeName].values()).map((v) => cloneValue(v as T)));
      }
    });
  }

  private async clearStore(storeName: StoreName): Promise<void> {
    this.memoryStores[storeName].clear();

    const db = await this.ensureDb();
    if (!db) {
      return;
    }

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        this.useMemoryFallback = true;
        resolve();
      }
    });
  }

  // --- Identity ---

  async getIdentity(): Promise<StoredIdentityRecord | null> {
    return this.getRecord<StoredIdentityRecord>('identity', 'local');
  }

  async saveIdentity(record: StoredIdentityRecord): Promise<void> {
    await this.putRecord('identity', 'local', record as unknown as Record<string, unknown>);
  }

  async clearIdentity(): Promise<void> {
    await this.deleteRecord('identity', 'local');
  }

  // --- Room Snapshots (Lamport state cache) ---

  async getRoomSnapshot<T = ReplicatedRoomSnapshot>(
    roomId: string
  ): Promise<RoomSnapshotRecord<T> | null> {
    return this.getRecord<RoomSnapshotRecord<T>>('room_snapshots', roomId);
  }

  async saveRoomSnapshot<T = ReplicatedRoomSnapshot>(
    roomId: string,
    lamportCounter: number,
    snapshot: T
  ): Promise<void> {
    const existing = await this.getRoomSnapshot<T>(roomId);
    if (existing && existing.lamportCounter > lamportCounter) {
      return;
    }
    const record: RoomSnapshotRecord<T> = {
      roomId,
      lamportCounter,
      updatedAt: Date.now(),
      snapshot,
    };
    await this.putRecord('room_snapshots', roomId, record as unknown as Record<string, unknown>);
  }

  async deleteRoomSnapshot(roomId: string): Promise<void> {
    await this.deleteRecord('room_snapshots', roomId);
  }

  // --- Recent Rooms ---

  async listRecentRooms(limit = MAX_RECENT_ROOMS): Promise<RecentRoomRecord[]> {
    const items = await this.getAllRecords<RecentRoomRecord>('recent_rooms');
    items.sort((a, b) => b.lastJoinedAt - a.lastJoinedAt);
    return items.slice(0, limit);
  }

  async upsertRecentRoom(room: RecentRoomRecord): Promise<void> {
    await this.putRecord('recent_rooms', room.roomId, room as unknown as Record<string, unknown>);

    const all = await this.getAllRecords<RecentRoomRecord>('recent_rooms');
    if (all.length > MAX_RECENT_ROOMS) {
      all.sort((a, b) => b.lastJoinedAt - a.lastJoinedAt);
      const stale = all.slice(MAX_RECENT_ROOMS);
      for (const item of stale) {
        await this.deleteRecord('recent_rooms', item.roomId);
      }
    }
  }

  async removeRecentRoom(roomId: string): Promise<void> {
    await this.deleteRecord('recent_rooms', roomId);
  }

  async clearRecentRooms(): Promise<void> {
    await this.clearStore('recent_rooms');
  }

  // --- Watch History ---

  async listWatchHistory(options?: {
    roomId?: string;
    limit?: number;
  }): Promise<StoredWatchHistoryEntry[]> {
    const all = await this.getAllRecords<StoredWatchHistoryEntry>('watch_history');
    const filtered = options?.roomId ? all.filter((e) => e.roomId === options.roomId) : all;
    filtered.sort((a, b) => b.playedAtMs - a.playedAtMs);
    return options?.limit ? filtered.slice(0, options.limit) : filtered;
  }

  async addWatchHistoryEntry(entry: StoredWatchHistoryEntry): Promise<void> {
    await this.putRecord('watch_history', entry.id, entry as unknown as Record<string, unknown>);

    const all = await this.getAllRecords<StoredWatchHistoryEntry>('watch_history');
    if (all.length > MAX_WATCH_HISTORY) {
      all.sort((a, b) => b.playedAtMs - a.playedAtMs);
      const stale = all.slice(MAX_WATCH_HISTORY);
      for (const item of stale) {
        await this.deleteRecord('watch_history', item.id);
      }
    }
  }

  async clearWatchHistory(roomId?: string): Promise<void> {
    if (!roomId) {
      await this.clearStore('watch_history');
      return;
    }
    const all = await this.getAllRecords<StoredWatchHistoryEntry>('watch_history');
    for (const item of all) {
      if (item.roomId === roomId) {
        await this.deleteRecord('watch_history', item.id);
      }
    }
  }

  async exportWatchHistoryJson(options?: { roomId?: string }): Promise<string> {
    const entries = await this.listWatchHistory({ roomId: options?.roomId });
    return serializeWatchHistoryToJson(entries);
  }

  async exportWatchHistoryMarkdown(options?: { roomId?: string }): Promise<string> {
    const entries = await this.listWatchHistory({ roomId: options?.roomId });
    return serializeWatchHistoryToMarkdown(entries);
  }

  // --- Device Preferences ---

  async getDevicePreferences<T = Record<string, unknown>>(): Promise<T | null> {
    const record = await this.getRecord<StoredDevicePreferencesRecord<T>>(
      'device_preferences',
      'local'
    );
    return record ? record.preferences : null;
  }

  async saveDevicePreferences<T extends Record<string, unknown>>(preferences: T): Promise<void> {
    const record: StoredDevicePreferencesRecord<T> = {
      id: 'local',
      updatedAt: Date.now(),
      preferences,
    };
    await this.putRecord(
      'device_preferences',
      'local',
      record as unknown as Record<string, unknown>
    );
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.openPromise = null;
    }
  }
}

export function createKadrStorage(dbName?: string): KadrStorage {
  return new KadrStorage(dbName);
}

export const kadrStorage = createKadrStorage();
