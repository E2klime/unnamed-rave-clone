import type { KadrStorage } from './storage';
import { DesktopTauriBridge, isTauriEnvironment } from './tauri';
import {
  isTelegramMiniAppEnvironment,
  isTelegramSimulationRequested,
  TelegramBridge,
} from './telegram';
import type { PlatformBridge, PlatformKind } from './types';
import { WebPWABridge } from './web-pwa';

export interface CreatePlatformBridgeOptions {
  readonly forcePlatform?: PlatformKind;
  readonly storage?: KadrStorage;
  readonly simulateTelegram?: boolean;
}

/**
 * Auto-detect runtime platform (Telegram Mini App, `?tma_sim=1` preview,
 * Desktop Tauri v2, or Web PWA) and construct the matching `PlatformBridge`.
 */
export function createPlatformBridge(
  options: CreatePlatformBridgeOptions = {}
): PlatformBridge {
  const { forcePlatform, storage, simulateTelegram } = options;

  if (forcePlatform === 'telegram') {
    return new TelegramBridge({
      storage,
      simulated: simulateTelegram ?? !isTelegramMiniAppEnvironment(),
    });
  }
  if (forcePlatform === 'tauri') {
    return new DesktopTauriBridge(storage);
  }
  if (forcePlatform === 'web-pwa') {
    return new WebPWABridge(storage);
  }

  if (isTelegramMiniAppEnvironment()) {
    return new TelegramBridge({ storage, simulated: false });
  }

  if (simulateTelegram || isTelegramSimulationRequested()) {
    return new TelegramBridge({ storage, simulated: true });
  }

  if (isTauriEnvironment()) {
    return new DesktopTauriBridge(storage);
  }

  return new WebPWABridge(storage);
}

export * from './types';
export * from './deeplink';
export * from './identity';
export * from './storage';
export * from './audio-unlocker';
export * from './telegram';
export * from './web-pwa';
export * from './tauri';
