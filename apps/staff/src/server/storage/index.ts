// The staff app's storage: the settings a staff member saved in the Storage page, read from the database (settings.ts, a copy of
// the company app's). No environment variable configures storage. Nothing here changes a bucket's policy or ACLs.
import type { PrismaClient } from '@prisma/client';
import type { StaffConfig } from '../config.js';
import { createSettingsStorage, type SettingsStorage } from './settings.js';

export * from './types.js';
export { isSettingsStorage, pinStorage, StorageNotConfiguredError, STORAGE_NOT_SET_UP, type SettingsStorage } from './settings.js';

export function createPlatformStorage(deps: { prisma: Pick<PrismaClient, 'platformStorage'>; config: StaffConfig; fetchImpl?: typeof fetch; now?: () => Date }): SettingsStorage {
  return createSettingsStorage({
    prisma: deps.prisma, keyring: deps.config.keyring, isProduction: deps.config.isProduction,
    appUrl: deps.config.appUrl ?? deps.config.staffUrl, authSecret: deps.config.authSecret, fetchImpl: deps.fetchImpl, now: deps.now,
  });
}
