/**
 * Declarative zero-touch Media Provider Registry with optional JSON feature-flag overrides.
 * Adding, disabling, or reordering any provider requires editing only this list or passing overrides.
 */
import type { MediaProviderPlugin, ParsedMediaRef, ProviderId } from './types';
import { directMediaProvider } from './direct-media';
import { localFileProvider } from './local-file';
import { okruProvider } from './okru';
import { rutubeProvider } from './rutube';
import { twitchProvider } from './twitch';
import { vimeoProvider } from './vimeo';
import { vkvideoProvider } from './vkvideo';
import { youtubeProvider } from './youtube';

export interface ProviderRegistryOverrides {
  /** Override enablement per provider id (e.g. from remote JSON feature flags). */
  readonly enabled?: Readonly<Partial<Record<ProviderId, boolean>>>;
  /** Optional explicit display & match priority order. Unlisted enabled providers follow in default order. */
  readonly order?: readonly ProviderId[];
}

export interface ProviderRegistry {
  readonly all: readonly MediaProviderPlugin[];
  getEnabled(): readonly MediaProviderPlugin[];
  getById(id: ProviderId): MediaProviderPlugin | undefined;
  resolve(input: string): ParsedMediaRef | null;
}

/**
 * Canonical starter providers in default matching order.
 * Domain-specific providers precede `direct-media` so platform URLs always bind to their native SDK.
 */
export const STARTER_PROVIDER_PLUGINS: readonly MediaProviderPlugin[] = [
  youtubeProvider,
  twitchProvider,
  vkvideoProvider,
  rutubeProvider,
  vimeoProvider,
  okruProvider,
  localFileProvider,
  directMediaProvider,
] as const;

const PROVIDER_MAP = new Map<ProviderId, MediaProviderPlugin>(
  STARTER_PROVIDER_PLUGINS.map((plugin) => [plugin.id, plugin]),
);

/**
 * Parse a JSON feature-flag string safely into `ProviderRegistryOverrides`.
 */
export function parseProviderOverridesJson(rawJson: string | null | undefined): ProviderRegistryOverrides {
  if (!rawJson) return {};
  try {
    const parsed = JSON.parse(rawJson) as ProviderRegistryOverrides;
    if (!parsed || typeof parsed !== 'object') return {};
    return {
      enabled: parsed.enabled && typeof parsed.enabled === 'object' ? parsed.enabled : undefined,
      order: Array.isArray(parsed.order) ? parsed.order : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Create a provider registry instance applying optional feature-flag overrides.
 */
export function createProviderRegistry(
  overrides: ProviderRegistryOverrides = {},
): ProviderRegistry {
  const orderedPlugins = (() => {
    if (!overrides.order || overrides.order.length === 0) {
      return [...STARTER_PROVIDER_PLUGINS];
    }
    const seen = new Set<ProviderId>();
    const sorted: MediaProviderPlugin[] = [];
    for (const id of overrides.order) {
      const plugin = PROVIDER_MAP.get(id);
      if (plugin && !seen.has(id)) {
        seen.add(id);
        sorted.push(plugin);
      }
    }
    for (const plugin of STARTER_PROVIDER_PLUGINS) {
      if (!seen.has(plugin.id)) {
        sorted.push(plugin);
      }
    }
    return sorted;
  })();

  const enabledPlugins = orderedPlugins.filter((plugin) => {
    const override = overrides.enabled?.[plugin.id];
    return typeof override === 'boolean' ? override : plugin.enabledByDefault;
  });

  return {
    all: orderedPlugins,

    getEnabled(): readonly MediaProviderPlugin[] {
      return enabledPlugins;
    },

    getById(id: ProviderId): MediaProviderPlugin | undefined {
      return PROVIDER_MAP.get(id);
    },

    resolve(input: string): ParsedMediaRef | null {
      const trimmed = input.trim();
      if (!trimmed) return null;
      for (const plugin of enabledPlugins) {
        const matched = plugin.match(trimmed);
        if (matched) return matched;
      }
      return null;
    },
  };
}

export const defaultProviderRegistry: ProviderRegistry = createProviderRegistry();

export function getProviderById(id: ProviderId): MediaProviderPlugin | undefined {
  return defaultProviderRegistry.getById(id);
}

export function resolveMediaInput(
  input: string,
  overrides?: ProviderRegistryOverrides,
): ParsedMediaRef | null {
  return overrides
    ? createProviderRegistry(overrides).resolve(input)
    : defaultProviderRegistry.resolve(input);
}
