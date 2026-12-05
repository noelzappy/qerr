import type { PrismaClient } from '@prisma/client';
import type { AppConfig } from '../config.js';
import { createSettingsStorage, type SettingsStorage } from './settings.js';

export * from './types.js';
export { isSettingsStorage, pinStorage, StorageNotConfiguredError, STORAGE_NOT_SET_UP, type SettingsStorage } from './settings.js';

// The deployment's storage: the settings a staff member saved in the staff panel (Storage), read from the database (settings.ts).
// No environment variable configures storage.
export function createPlatformStorage(deps: { prisma: Pick<PrismaClient, 'platformStorage'>; config: AppConfig; fetchImpl?: typeof fetch; now?: () => Date }): SettingsStorage {
  return createSettingsStorage({
    prisma: deps.prisma, keyring: deps.config.keyring, isProduction: deps.config.isProduction,
    appUrl: deps.config.appUrl, authSecret: deps.config.authSecret, fetchImpl: deps.fetchImpl, now: deps.now,
  });
}
