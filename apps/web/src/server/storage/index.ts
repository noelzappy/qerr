import { createHmac } from 'node:crypto';
import path from 'node:path';
import type { AppConfig } from '../config.js';
import { appRoot } from '../engine/root.js';
import { createLocalStorage } from './local.js';
import { createS3Storage } from './s3.js';
import type { Storage } from './types.js';

export * from './types.js';

export async function createStorage(config: AppConfig, fetchImpl: typeof fetch = fetch, now: () => Date = () => new Date()): Promise<Storage> {
  // An empty or "/" prefix would put the public prefix on top of the private keys (<companyId>/...): refuse it.
  if (config.storageDriver === 's3' && 'S3_PREFIX' in config.s3Env && !config.s3Env.S3_PREFIX!.replace(/^\/+/, '').trim()) throw new Error('S3_PREFIX must not be empty: the public prefix must be separate from the private keys');
  // Pack files live under packs/ (shared, read-only, never meant to be posted); the public prefix must hold only media to post.
  if (/^packs(\/|$)/.test((config.s3Env.S3_PREFIX ?? '').replace(/^\/+/, '').trim())) throw new Error('S3_PREFIX must not start with packs/: that is where the template library keeps its files');
  if (config.storageDriver === 's3') return createS3Storage(config.s3Env, fetchImpl, now);
  // The signing secret is derived, not the auth secret itself.
  const secret = createHmac('sha256', config.authSecret).update('local-storage-signing').digest('base64');
  const dir = path.resolve(appRoot() ?? process.cwd(), config.localStorageDir);
  const prefix = config.s3Env.S3_PREFIX?.replace(/^\/+/, '').replace(/\/?$/, '/') || 'public/';
  return createLocalStorage({ dir, appUrl: config.appUrl, secret, prefix, now });
}
