// The deployment's storage, set once here by a staff admin (page "Storage") and read by both apps from the one PlatformStorage row.
//
//   GET  /api/storage       the saved settings: driver, fields, the last four of the key id and secret, when and by whom. Never a key.
//                           Any staff account.
//   PUT  /api/storage       save. The key id and secret are optional when the row already holds them (absent = keep) and never come back.
//                           Staff admins only; a member gets 403.
//   POST /api/storage/test  write, read back and delete one probe object under `_probe/<random>`, outside the public prefix. Staff
//                           admins only, like a save: it writes to the bucket and reloads the settings.
//
// The key id and secret are stored encrypted with APP_ENCRYPTION_KEY (crypto.ts, the company app's cipher). Every save and test is
// audited with the staff id and field names, never a value. The app never changes a bucket's policy or ACLs.
import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { z } from 'zod';
import { logSecretsOf } from '../config.js';
import { encrypt, last4 } from '../crypto.js';
import type { StaffDeps, StaffEnv } from '../deps.js';
import { engineImport } from '../engine.js';
import { describeError, logger } from '../log.js';
import { HttpError, requireStaffAdmin } from '../middleware.js';
import { isSettingsStorage, STORAGE_NOT_SET_UP } from '../storage/index.js';
import { PLATFORM_STORAGE_ID, s3EnvOf, StorageNotConfiguredError } from '../storage/settings.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z0-9][a-z0-9-]{0,39}$/;
const PREFIX_SEGMENT = /^[A-Za-z0-9._-]+$/;
const KEY_ID = /^[A-Za-z0-9+/=_.-]{8,128}$/;
const PROBE_AREA = '_probe';

const body = z.object({
  driver: z.enum(['local', 's3']),
  endpoint: z.string().max(300).optional(),
  region: z.string().max(60).optional(),
  bucket: z.string().max(100).optional(),
  forcePathStyle: z.boolean().optional(),
  publicPrefix: z.string().max(300),
  publicBaseUrl: z.string().max(300).optional(),
  // Absent (or empty) keeps the saved one.
  accessKeyId: z.string().max(300).optional(),
  secretAccessKey: z.string().max(300).optional(),
}).strict();
export type StorageInput = z.infer<typeof body>;

export interface StorageFields {
  driver: 'local' | 's3';
  endpoint: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  publicPrefix: string;
  publicBaseUrl: string;
}

export interface Problem { field: string; message: string }

const isLocalHost = (u: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);

function httpsUrl(value: string, field: string, problems: Problem[], what: string): URL | null {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    problems.push({ field, message: `${what} must be a full URL starting with https://` });
    return null;
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocalHost(u))) problems.push({ field, message: `${what} must use https://` });
  else if (u.username || u.password || u.search || u.hash) problems.push({ field, message: `${what} must not hold a user name, a password, a query or a fragment` });
  else return u;
  return null;
}

// The public prefix is where a send copies the files Buffer fetches: it must be a folder of its own, apart from the private keys
// (`<companyId>/...`), the pack files (`packs/...`) and the probe objects (`_probe/...`).
export function normalPrefix(raw: string): string {
  return raw.trim().replace(/^\/+/, '');
}

/** What is wrong with a storage save, field by field (never a value). Empty when it may be saved. */
export function storageProblems(input: StorageInput, options: { isProduction: boolean; hasKeys: boolean }): { fields: StorageFields; problems: Problem[] } {
  const problems: Problem[] = [];
  const prefix = normalPrefix(input.publicPrefix);
  if (!prefix) problems.push({ field: 'publicPrefix', message: 'The public prefix must not be empty: it keeps the files Buffer fetches apart from the private ones' });
  else if (!prefix.endsWith('/')) problems.push({ field: 'publicPrefix', message: 'The public prefix must end with /' });
  else {
    const segments = prefix.slice(0, -1).split('/');
    if (segments.some((s) => !PREFIX_SEGMENT.test(s) || s === '.' || s === '..')) problems.push({ field: 'publicPrefix', message: 'The public prefix may hold only letters, digits, dots, dashes and underscores between its slashes' });
    else if (segments[0] === 'packs') problems.push({ field: 'publicPrefix', message: 'The public prefix must not start with packs/: that is where the template packs live' });
    else if (segments[0] === PROBE_AREA) problems.push({ field: 'publicPrefix', message: `The public prefix must not start with ${PROBE_AREA}/: that is where the connection test writes` });
    else if (UUID.test(segments[0]!)) problems.push({ field: 'publicPrefix', message: 'The public prefix must not start with an id: every company\'s private files start with its id' });
  }
  const fields: StorageFields = { driver: input.driver, endpoint: '', region: '', bucket: '', forcePathStyle: input.forcePathStyle ?? true, publicPrefix: prefix, publicBaseUrl: '' };
  if (input.driver === 'local') {
    if (options.isProduction) problems.push({ field: 'driver', message: 'A production server cannot keep its files in a local directory: choose S3' });
    return { fields, problems };
  }

  const endpoint = httpsUrl((input.endpoint ?? '').trim(), 'endpoint', problems, 'The endpoint');
  if (endpoint && endpoint.pathname !== '/') problems.push({ field: 'endpoint', message: 'The endpoint is the host only, without a path (the bucket goes in Bucket)' });
  else if (endpoint) fields.endpoint = endpoint.origin;
  const bucket = (input.bucket ?? '').trim();
  if (!BUCKET.test(bucket) || bucket.includes('..')) problems.push({ field: 'bucket', message: 'The bucket must be a bucket name: 3 to 63 lower-case letters, digits, dots and dashes' });
  fields.bucket = bucket;
  const region = (input.region ?? '').trim();
  if (region && !REGION.test(region)) problems.push({ field: 'region', message: 'The region must be a short name such as fsn1' });
  if (!region && endpoint && !endpoint.hostname.endsWith('.your-objectstorage.com')) problems.push({ field: 'region', message: 'The region is needed for this endpoint' });
  fields.region = region;
  const base = httpsUrl((input.publicBaseUrl ?? '').trim(), 'publicBaseUrl', problems, 'The public base URL');
  if (base) fields.publicBaseUrl = base.href.replace(/\/+$/, '');

  const keyId = input.accessKeyId?.trim() ?? '';
  const secret = input.secretAccessKey?.trim() ?? '';
  if (keyId && !KEY_ID.test(keyId)) problems.push({ field: 'accessKeyId', message: 'The access key id must be 8 to 128 letters and digits' });
  if (secret && (secret.length < 8 || /\s/.test(secret))) problems.push({ field: 'secretAccessKey', message: 'The secret key must be at least 8 characters, without spaces' });
  if (!options.hasKeys && !keyId) problems.push({ field: 'accessKeyId', message: 'Enter the access key id' });
  if (!options.hasKeys && !secret) problems.push({ field: 'secretAccessKey', message: 'Enter the secret key' });
  return { fields, problems };
}

interface S3ConfigModule { loadS3Config(env: Record<string, string | undefined>): unknown }

// The engine names the settings by their old variable names; the page calls them by its own labels.
const PAGE_NAMES: Array<[RegExp, string]> = [
  [/S3_ENDPOINT/g, 'Endpoint'], [/S3_REGION/g, 'Region'], [/S3_BUCKET/g, 'Bucket'], [/S3_PUBLIC_BASE_URL/g, 'Public base URL'],
  [/S3_PREFIX/g, 'Public prefix'], [/S3_ACCESS_KEY_ID/g, 'Access key id'], [/S3_SECRET_ACCESS_KEY/g, 'Secret key'], [/S3_PATH_STYLE/g, 'Path-style addresses'],
];
export const pageNames = (message: string): string => PAGE_NAMES.reduce((m, [re, name]) => m.replace(re, name), message.replace(/^The storage settings are not usable:\s*/, ''));

export const STORAGE_ADMIN_ONLY = 'Only a staff admin can change the storage settings or test the connection. Ask a staff admin to do it.';

export function storageRoutes(deps: StaffDeps): Hono<StaffEnv> {
  const app = new Hono<StaffEnv>();
  const adminOnly = requireStaffAdmin(STORAGE_ADMIN_ONLY);
  const row = () => deps.prisma.platformStorage.findUnique({ where: { id: PLATFORM_STORAGE_ID } });

  async function view() {
    const r = await row();
    const by = r?.updatedByStaffId ? await deps.prisma.staffUser.findUnique({ where: { id: r.updatedByStaffId }, select: { id: true, name: true } }) : null;
    return {
      configured: !!r,
      production: deps.config.isProduction,
      // With nothing saved: a local directory in development, nothing at all in production.
      notSetUp: !r && deps.config.isProduction ? STORAGE_NOT_SET_UP : null,
      driver: r?.driver ?? null,
      endpoint: r?.endpoint ?? '',
      region: r?.region ?? '',
      bucket: r?.bucket ?? '',
      forcePathStyle: r?.forcePathStyle ?? true,
      publicPrefix: r?.publicPrefix ?? '',
      publicBaseUrl: r?.publicBaseUrl ?? '',
      keyIdLast4: r?.keyIdLast4 ?? null,
      secretLast4: r?.secretLast4 ?? null,
      updatedAt: r?.updatedAt ?? null,
      updatedBy: r?.updatedByStaffId ? { id: r.updatedByStaffId, name: by?.name ?? null } : null,
    };
  }

  app.get('/', async (c) => c.json(await view()));

  app.put('/', adminOnly, async (c) => {
    const parsed = body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'The storage settings are not valid', problems: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) }, 400);
    }
    const input = parsed.data;
    const before = await row();
    const hasKeys = before?.driver === 's3' && !!before.accessKeyIdEnc && !!before.secretAccessKeyEnc;
    const { fields, problems } = storageProblems(input, { isProduction: deps.config.isProduction, hasKeys });
    if (problems.length) return c.json({ error: 'The storage settings are not valid', problems }, 400);

    const keyId = input.accessKeyId?.trim() || null;
    const secret = input.secretAccessKey?.trim() || null;
    let keys: { accessKeyIdEnc: string | null; secretAccessKeyEnc: string | null; keyIdLast4: string | null; secretLast4: string | null };
    if (fields.driver === 'local') keys = { accessKeyIdEnc: null, secretAccessKeyEnc: null, keyIdLast4: null, secretLast4: null };
    else {
      keys = {
        accessKeyIdEnc: keyId ? encrypt(keyId, deps.config.keyring) : before!.accessKeyIdEnc,
        secretAccessKeyEnc: secret ? encrypt(secret, deps.config.keyring) : before!.secretAccessKeyEnc,
        keyIdLast4: keyId ? last4(keyId) : before!.keyIdLast4,
        secretLast4: secret ? last4(secret) : before!.secretLast4,
      };
      // The engine reads the same fields when it builds its client: whatever it would refuse is refused here, by message only (a
      // kept key stands in as a placeholder: the engine only checks that one is there).
      try {
        const s3 = await engineImport<S3ConfigModule>('storage/s3');
        s3.loadS3Config(s3EnvOf(fields, keyId ?? 'kept-key-id', secret ?? 'kept-secret-key'));
      } catch (err) {
        // Masked with this request's own keys too (not held yet), and the engine's variable names given as the page's field names.
        const message = describeError(err, [...logSecretsOf(deps.config), keyId ?? '', secret ?? '']).message;
        return c.json({ error: 'The storage settings are not valid', problems: [{ field: 'driver', message: pageNames(message) }] }, 400);
      }
    }

    const staff = c.get('staff');
    const changed = (Object.keys(fields) as Array<keyof StorageFields>).filter((k) => before?.[k] !== fields[k]);
    await deps.prisma.$transaction(async (tx) => {
      const data = { ...fields, ...keys, updatedByStaffId: staff.id };
      await tx.platformStorage.upsert({ where: { id: PLATFORM_STORAGE_ID }, create: { id: PLATFORM_STORAGE_ID, ...data }, update: data });
      // Field names only, never a value.
      await tx.staffAuditLog.create({
        data: { staffId: staff.id, action: 'platform.storage.save', companyId: null, detail: { driver: fields.driver, changed, keyIdChanged: !!keyId, secretChanged: !!secret } },
      });
    });
    // This process uses the new settings from the next call on; the company app follows within a few seconds.
    if (isSettingsStorage(deps.storage)) await deps.storage.reload().catch(() => undefined);
    logger.info('platform.storage_saved', { requestId: c.get('requestId'), staffId: staff.id, driver: fields.driver, changed });
    return c.json(await view());
  });

  app.post('/test', adminOnly, async (c) => {
    const staff = c.get('staff');
    const key = `${PROBE_AREA}/${randomBytes(24).toString('base64url')}`;
    const probe = Buffer.from(`Qerr storage probe ${deps.now().toISOString()}`);
    let error: string | null = null;
    try {
      // A failed read of the saved row is reported as such: the test never probes the storage held before the last save.
      const storage = isSettingsStorage(deps.storage)
        ? await deps.storage.reload().catch((err: unknown) => {
          // Storage not set up, a local directory in production or settings that cannot be used: its own words, said as they are.
          if (err instanceof StorageNotConfiguredError || err instanceof HttpError) throw err;
          logger.warn('platform.storage_test_read_failed', { requestId: c.get('requestId'), ...describeError(err, logSecretsOf(deps.config)) });
          throw new HttpError(503, 'Could not read the saved storage settings. Try the test again.');
        })
        : deps.storage;
      if (key.startsWith(storage.publicConfig.prefix)) throw new HttpError(409, 'The probe would sit under the public prefix: change the prefix');
      await storage.putObject(key, probe, 'text/plain');
      let readBack: Error | null = null;
      try {
        const back = await storage.getObject(key);
        if (!back.equals(probe)) readBack = new Error('The object read back is not the one written');
      } catch (err) {
        readBack = err as Error;
      }
      await storage.deleteObject(key);
      if (readBack) throw readBack;
    } catch (err) {
      error = err instanceof HttpError ? err.message : describeError(err, logSecretsOf(deps.config)).message;
    }
    await deps.prisma.staffAuditLog.create({ data: { staffId: staff.id, action: 'platform.storage.test', companyId: null, detail: { ok: error === null } } });
    logger.info('platform.storage_tested', { requestId: c.get('requestId'), staffId: staff.id, ok: error === null });
    return c.json(error === null ? { ok: true } : { ok: false, error });
  });

  return app;
}
