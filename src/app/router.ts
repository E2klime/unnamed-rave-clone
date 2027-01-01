import { encodeStartAppParam, parseWebLocation } from '../platform/deeplink';
import type { PlatformBridge, RoomInvitePayload } from '../platform/types';

export type AppRoute =
  | { readonly view: 'launcher' }
  | {
      readonly view: 'room';
      readonly invite: RoomInvitePayload;
      readonly isNewRoom?: boolean;
    };

export interface NavigateOptions {
  readonly replace?: boolean;
  readonly isNewRoom?: boolean;
}

function preserveDevQueryParams(currentSearch: string): string {
  if (!currentSearch) {
    return '';
  }
  const incoming = new URLSearchParams(currentSearch);
  const kept = new URLSearchParams();
  const tmaSim = incoming.get('tma_sim');
  if (tmaSim) {
    kept.set('tma_sim', tmaSim);
  }
  const serialized = kept.toString();
  return serialized ? `?${serialized}` : '';
}

function routesEqual(a: AppRoute, b: AppRoute): boolean {
  if (a.view !== b.view) {
    return false;
  }
  if (a.view === 'launcher' && b.view === 'launcher') {
    return true;
  }
  if (a.view === 'room' && b.view === 'room') {
    return (
      a.invite.roomId === b.invite.roomId && a.invite.roomSecret === b.invite.roomSecret
    );
  }
  return false;
}

function hasSecretQueryParam(currentSearch: string): boolean {
  if (!currentSearch) {
    return false;
  }
  const params = new URLSearchParams(currentSearch);
  return params.has('startapp') || params.has('tgWebAppStartParam');
}

function scrubSecretQueryParams(currentSearch: string): string {
  if (!currentSearch) {
    return '';
  }
  const params = new URLSearchParams(currentSearch);
  params.delete('startapp');
  params.delete('tgWebAppStartParam');
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

function scrubLocationIfNeeded(invite: RoomInvitePayload): void {
  if (typeof window === 'undefined' || !window.history) {
    return;
  }
  if (!hasSecretQueryParam(window.location.search)) {
    return;
  }
  const preservedSearch = scrubSecretQueryParams(window.location.search);
  const nextUrl = `/r/${invite.roomId}${preservedSearch}#k=${invite.roomSecret}`;
  try {
    window.history.replaceState({ roomId: invite.roomId }, '', nextUrl);
  } catch {
    // Sandboxed WebView history restriction
  }
}

export class AppRouter {
  private currentRoute: AppRoute;
  private readonly listeners = new Set<(route: AppRoute) => void>();
  private cleanupListeners: (() => void) | null = null;

  constructor(bridge?: PlatformBridge) {
    const initialInvite =
      bridge?.getInitialInvite() ??
      (typeof window !== 'undefined'
        ? parseWebLocation({
            pathname: window.location.pathname,
            hash: window.location.hash,
            search: window.location.search,
          })
        : null);

    this.currentRoute = initialInvite
      ? { view: 'room', invite: initialInvite, isNewRoom: false }
      : { view: 'launcher' };

    if (initialInvite) {
      scrubLocationIfNeeded(initialInvite);
    }

    if (typeof window !== 'undefined') {
      const syncFromWindowLocation = () => {
        const parsed = parseWebLocation({
          pathname: window.location.pathname,
          hash: window.location.hash,
          search: window.location.search,
        });
        if (parsed) {
          scrubLocationIfNeeded(parsed);
        }
        const next: AppRoute = parsed
          ? { view: 'room', invite: parsed, isNewRoom: false }
          : { view: 'launcher' };
        this.setRoute(next);
      };

      window.addEventListener('popstate', syncFromWindowLocation);
      window.addEventListener('hashchange', syncFromWindowLocation);

      this.cleanupListeners = () => {
        window.removeEventListener('popstate', syncFromWindowLocation);
        window.removeEventListener('hashchange', syncFromWindowLocation);
      };
    }
  }

  getRoute(): AppRoute {
    return this.currentRoute;
  }

  subscribe(listener: (route: AppRoute) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setRoute(next: AppRoute): void {
    if (routesEqual(this.currentRoute, next)) {
      return;
    }
    this.currentRoute = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }

  navigateToRoom(invite: RoomInvitePayload, options: NavigateOptions = {}): void {
    // Validate cross-platform invite constraints before mutating browser URL
    encodeStartAppParam(invite);

    const next: AppRoute = {
      view: 'room',
      invite,
      isNewRoom: Boolean(options.isNewRoom),
    };

    if (typeof window !== 'undefined' && window.history) {
      const keptQuery = preserveDevQueryParams(window.location.search);
      const nextUrl = `/r/${invite.roomId}${keptQuery}#k=${invite.roomSecret}`;
      try {
        if (options.replace) {
          window.history.replaceState({ roomId: invite.roomId }, '', nextUrl);
        } else {
          window.history.pushState({ roomId: invite.roomId }, '', nextUrl);
        }
      } catch {
        // Sandboxed WebView history restriction — still update in-memory route
      }
    }

    this.setRoute(next);
  }

  navigateToLauncher(options: { replace?: boolean } = {}): void {
    const next: AppRoute = { view: 'launcher' };

    if (typeof window !== 'undefined' && window.history) {
      const keptQuery = preserveDevQueryParams(window.location.search);
      const nextUrl = `/${keptQuery}`;
      try {
        if (options.replace) {
          window.history.replaceState({}, '', nextUrl);
        } else {
          window.history.pushState({}, '', nextUrl);
        }
      } catch {
        // Ignore history restriction
      }
    }

    this.setRoute(next);
  }

  destroy(): void {
    this.cleanupListeners?.();
    this.cleanupListeners = null;
    this.listeners.clear();
  }
}

export function createAppRouter(bridge?: PlatformBridge): AppRouter {
  return new AppRouter(bridge);
}
