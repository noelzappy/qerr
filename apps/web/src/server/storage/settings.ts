// The deployment's storage, as a staff member set it in the staff panel (Storage): the one PlatformStorage row. `deps.storage` is a
// SettingsStorage, a Storage like any other driver: it reads the row, decrypts the key id and secret (APP_ENCRYPTION_KEY), builds the
// s3 or local driver (s3.ts, local.ts, unchanged) and keeps it until the row changes. The row is looked at again at most
// every STORAGE_RECHECK_MS, so a staff save reaches this process within a few seconds.
//
// No row: in development and tests a local directory (<web app>/.data/storage, public prefix "public/"); in production every call
// refuses with StorageNotConfiguredError (503, STORAGE_NOT_SET_UP), which routes answer as it is and jobs record as their error. It
// is an HttpError, so the send job reports it as a refusal before anything reached Buffer, never as something to retry.
//
// The staff app holds a copy of this file (apps/staff/src/server/storage/settings.ts; it imports nothing from apps/web): keep the two
// in step. Nothing here changes a bucket's policy or ACLs.
import { createHmac } from 'node:crypto';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { decrypt, type Keyring } from '../crypto.js';
import { appRoot } from '../engine/root.js';
import { HttpError } from '../http.js';
import { describeError, logger } from '../log.js';
import { createLocalStorage, type LocalStorage } from './local.js';
import { createS3Storage } from './s3.js';
import { holdStorageSecrets } from './secrets.js';
import type { Storage } from './types.js';

export const PLATFORM_STORAGE_ID = 'platform';
export const STORAGE_RECHECK_MS = 5_000;
export const DEFAULT_PUBLIC_PREFIX = 'public/';
export const STORAGE_NOT_SET_UP = 'Storage is not set up yet. A staff member sets it in the staff panel, Storage.';
const LOCAL_IN_PRODUCTION = 'Storage is set to a local directory, which a production server does not use. A staff member sets it in the staff panel, Storage.';
const UNUSABLE = 'The storage settings cannot be used. A staff member checks them in the staff panel, Storage.';

export class StorageNotConfiguredError extends HttpError {
  constructor(message = STORAGE_NOT_SET_UP) {
    super(503, message);
    this.name = 'StorageNotConfiguredError';
  }
}

// The saved row as the engine's loadS3Config reads it (S3_PREFIX is the public prefix, S3_PATH_STYLE the path style).
export interface PlatformStorageRow {
  driver: string;
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  publicPrefix: string;
  publicBaseUrl: string;
}

export function s3EnvOf(row: PlatformStorageRow, accessKeyId: string, secretAccessKey: string): Record<string, string> {
  return {
    S3_ENDPOINT: row.endpoint, S3_REGION: row.region, S3_BUCKET: row.bucket, S3_PUBLIC_BASE_URL: row.publicBaseUrl, S3_PREFIX: row.publicPrefix,
    S3_PATH_STYLE: row.forcePathStyle ? 'true' : 'false', S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey,
  };
}

export interface SettingsStorage extends Storage {
  // The local driver's signed-link checks (routes/local-storage.ts); false while the saved driver is not local.
  verify(key: string, exp: number, sig: string): boolean;
  isPublicKey(key: string): boolean;
  // The driver for the saved settings, read again when the last look is older than STORAGE_RECHECK_MS.
  current(): Promise<Storage>;
  // Reads the row now (after a save in this process).
  reload(): Promise<Storage>;
}

export interface SettingsStorageOptions {
  prisma: Pick<PrismaClient, 'platformStorage'>;
  keyring: Keyring;
  isProduction: boolean;
  // The local driver's links (development only) and the secret its signing key is derived from.
  appUrl: string;
  authSecret: string;
  // Absolute; default <web app>/.data/storage.
  localDir?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  recheckMs?: number;
}

// True for the settings-backed storage (not the memory storage tests inject).
export function isSettingsStorage(s: Storage): s is SettingsStorage {
  return typeof (s as Partial<SettingsStorage>).reload === 'function' && typeof (s as Partial<SettingsStorage>).current === 'function';
}

// The one driver the saved settings give now. An operation that writes several objects, or reads the public prefix and then writes
// under it (a send), holds this for its whole run, so a staff save in the middle cannot split it across two storages.
export async function pinStorage(s: Storage): Promise<Storage> {
  return isSettingsStorage(s) ? s.current() : s;
}

export function defaultLocalDir(): string {
  return path.resolve(appRoot() ?? process.cwd(), '.data/storage');
}

export function createSettingsStorage(options: SettingsStorageOptions): SettingsStorage {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const recheckMs = options.recheckMs ?? STORAGE_RECHECK_MS;
  const localDir = options.localDir ?? defaultLocalDir();
  // The signing secret is derived, not the auth secret itself.
  const localSecret = createHmac('sha256', options.authSecret).update('local-storage-signing').digest('base64');

  let held: { driver: Storage; stamp: string; checkedAt: number } | null = null;
  let failure: { error: StorageNotConfiguredError; checkedAt: number } | null = null;
  let inflight: Promise<Storage> | null = null;

  const clock = () => now().getTime();
  const local = (prefix: string): LocalStorage => createLocalStorage({ dir: localDir, appUrl: options.appUrl, secret: localSecret, prefix, now });
  const refuse = (error: StorageNotConfiguredError): never => {
    held = null;
    failure = { error, checkedAt: clock() };
    throw error;
  };
  const unusable = (err: unknown): never => {
    // The engine and the cipher never put a value in their messages; describeError masks the held secrets all the same.
    logger.warn('storage.settings_unusable', describeError(err));
    return refuse(new StorageNotConfiguredError(UNUSABLE));
  };

  // strict (reload, after a save): a read error is thrown, never answered with the driver held, which may be the settings before the save.
  async function load(strict = false): Promise<Storage> {
    let row: Awaited<ReturnType<typeof options.prisma.platformStorage.findUnique>>;
    try {
      row = await options.prisma.platformStorage.findUnique({ where: { id: PLATFORM_STORAGE_ID } });
    } catch (err) {
      // The database did not answer the re-check: keep the driver already built rather than refuse every storage call.
      if (!held || strict) throw err;
      logger.warn('storage.recheck_failed', describeError(err));
      held.checkedAt = clock();
      return held.driver;
    }
    // Every saved value, not only updatedAt: two saves in the same millisecond still differ.
    const stamp = row ? JSON.stringify([row.updatedAt.toISOString(), row.driver, row.endpoint, row.region, row.bucket, row.forcePathStyle, row.publicPrefix, row.publicBaseUrl, row.accessKeyIdEnc, row.secretAccessKeyEnc]) : 'none';
    if (held && held.stamp === stamp) {
      held.checkedAt = clock();
      return held.driver;
    }
    let driver: Storage;
    if (!row) {
      if (options.isProduction) return refuse(new StorageNotConfiguredError());
      driver = local(DEFAULT_PUBLIC_PREFIX);
    } else if (row.driver === 'local') {
      if (options.isProduction) return refuse(new StorageNotConfiguredError(LOCAL_IN_PRODUCTION));
      driver = local(row.publicPrefix);
    } else if (row.driver === 's3' && row.accessKeyIdEnc && row.secretAccessKeyEnc) {
      let accessKeyId: string;
      let secretAccessKey: string;
      try {
        accessKeyId = decrypt(row.accessKeyIdEnc, options.keyring);
        secretAccessKey = decrypt(row.secretAccessKeyEnc, options.keyring);
      } catch (err) {
        return unusable(err);
      }
      holdStorageSecrets(accessKeyId, secretAccessKey);
      try {
        driver = await createS3Storage(s3EnvOf(row, accessKeyId, secretAccessKey), fetchImpl, now);
      } catch (err) {
        return unusable(err);
      }
    } else {
      return unusable(new Error('The saved storage driver is not usable'));
    }
    held = { driver, stamp, checkedAt: clock() };
    failure = null;
    return driver;
  }

  function current(): Promise<Storage> {
    if (held && clock() - held.checkedAt < recheckMs) return Promise.resolve(held.driver);
    if (!held && failure && clock() - failure.checkedAt < recheckMs) return Promise.reject(failure.error);
    inflight ??= load().finally(() => { inflight = null; });
    return inflight;
  }

  async function reload(): Promise<Storage> {
    if (inflight) await inflight.catch(() => undefined);
    if (held) held.checkedAt = -Infinity;
    failure = null;
    inflight ??= load(true).finally(() => { inflight = null; });
    return inflight;
  }

  // For the parts of Storage that are not async (kind, publicConfig, publicUrl): the driver last read. A stale one starts a read in
  // the background; before the first read there is none, and the call refuses like the async ones.
  function driverNow(): Storage {
    if (!held || clock() - held.checkedAt >= recheckMs) void current().catch(() => undefined);
    if (held) return held.driver;
    throw failure?.error ?? new StorageNotConfiguredError();
  }
  const localNow = (): LocalStorage | null => {
    const d = driverNow();
    return d.kind === 'local' ? (d as LocalStorage) : null;
  };

  return {
    get kind() { return driverNow().kind; },
    get publicConfig() { return driverNow().publicConfig; },
    putObject: async (key, body, contentType) => (await current()).putObject(key, body, contentType),
    headObject: async (key) => (await current()).headObject(key),
    getObject: async (key) => (await current()).getObject(key),
    deleteObject: async (key) => (await current()).deleteObject(key),
    presignGet: async (key, ttlSeconds) => (await current()).presignGet(key, ttlSeconds),
    publicUrl: (key) => driverNow().publicUrl(key),
    verify: (key, exp, sig) => localNow()?.verify(key, exp, sig) ?? false,
    isPublicKey: (key) => localNow()?.isPublicKey(key) ?? false,
    current,
    reload,
  };
}
