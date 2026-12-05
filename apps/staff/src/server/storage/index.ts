// The staff app's storage, built from the same variables as the company app's (STORAGE_DRIVER, S3_*, LOCAL_STORAGE_DIR). Copied from
// apps/web/src/server/storage/index.ts (the staff app imports nothing from apps/web); keep the two in step.
// The secret key is only read from the environment (config.s3Env), never logged. Nothing here changes a bucket's policy or ACLs.
import { createHmac } from 'node:crypto';
import path from 'node:path';
import type { StaffConfig } from '../config.js';
import { createLocalStorage } from './local.js';
import { createS3Storage } from './s3.js';
import type { Storage } from './types.js';

export * from './types.js';

export async function createStorage(config: StaffConfig, fetchImpl: typeof fetch = fetch, now: () => Date = () => new Date()): Promise<Storage> {
  // An empty or "/" prefix would put the public prefix on top of the private keys (<companyId>/...): refuse it.
  if (config.storageDriver === 's3' && 'S3_PREFIX' in config.s3Env && !config.s3Env.S3_PREFIX!.replace(/^\/+/, '').trim()) throw new Error('S3_PREFIX must not be empty: the public prefix must be separate from the private keys');
  if (config.storageDriver === 's3') return createS3Storage(config.s3Env, fetchImpl, now);
  // The signing secret is derived, not the session secret itself.
  const secret = createHmac('sha256', config.authSecret).update('local-storage-signing').digest('base64');
  const dir = path.resolve(process.cwd(), config.localStorageDir);
  const prefix = config.s3Env.S3_PREFIX?.replace(/^\/+/, '').replace(/\/?$/, '/') || 'public/';
  return createLocalStorage({ dir, appUrl: config.appUrl ?? config.staffUrl, secret, prefix, now });
}
