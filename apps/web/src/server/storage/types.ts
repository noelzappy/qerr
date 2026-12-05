import { randomBytes } from 'node:crypto';

// The storage interface the app uses. Drivers: s3 (Hetzner Object Storage), local (a directory) and memory (tests).
export interface StoredObjectInfo {
  exists: boolean;
  size?: number;
  contentType?: string;
}

export interface Storage {
  kind: 'local' | 's3' | 'memory';
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  headObject(key: string): Promise<StoredObjectInfo>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  // A short-lived URL a browser can read a private object from.
  presignGet(key: string, ttlSeconds: number): Promise<string>;
  // The permanent URL of an object under the public prefix (what Buffer is given).
  publicUrl(key: string): string;
  publicConfig: { prefix: string; publicBaseUrl: string };
}

// Private objects (<companyId>/vault/, <companyId>/renders/, <companyId>/brand/) sit in a bucket that is publicly readable, so
// their URL is the only protection: a 32-byte random segment (43 base64url characters) is part of every key, drawn per object at
// write time. Every key starts with the company it belongs to. The key is stored in the database, so nothing needs to derive it.
export function privateKey(scope: { companyId: string }, area: 'vault' | 'renders' | 'brand', ...rest: string[]): string {
  return [scope.companyId, area, randomBytes(32).toString('base64url'), ...rest].join('/');
}

export class StorageError extends Error {
  constructor(message: string, public code: 'not_found' | 'invalid_key' | 'unavailable' = 'unavailable') {
    super(message);
    this.name = 'StorageError';
  }
}

// Keys are relative, use '/' and never climb out of the area they sit in.
export function assertSafeKey(key: string): void {
  if (!key || key.length > 1024 || key.startsWith('/') || key.includes('\\') || key.includes('\0') || key.split('/').some((p) => p === '' || p === '.' || p === '..')) {
    throw new StorageError('The storage key is not valid', 'invalid_key');
  }
}

// A private key belongs to one company: it starts with that company's id. Anything else is answered as not found, the same
// error a missing object gives, so a key that is known (a guess, a leaked link) tells another company nothing.
export function assertCompanyKey(scope: { companyId: string }, key: string): void {
  assertSafeKey(key);
  if (!key.startsWith(`${scope.companyId}/`)) throw new StorageError('Object not found', 'not_found');
}

// What a company may put under the public prefix: `<public prefix><companyId>/`. Only media about to be posted goes there.
export function publicPrefixFor(scope: { companyId: string }, publicConfig: { prefix: string }): string {
  return `${publicConfig.prefix}${scope.companyId}/`;
}

export function publicKeyFor(scope: { companyId: string }, publicConfig: { prefix: string }, ...rest: string[]): string {
  const key = [publicPrefixFor(scope, publicConfig).replace(/\/$/, ''), ...rest].join('/');
  assertSafeKey(key);
  return key;
}

// The storage one company's code uses: every read, write, presign and delete of a private key goes through assertCompanyKey. Writes,
// heads and deletes also reach the company's own public prefix (`<public prefix><companyId>/`, where a send copies the files about to be
// posted), never another company's public prefix and never the bare public prefix. Reads and signed links stay private-only, and
// publicUrl only names keys under the company's own public prefix.
export function storageForCompany(storage: Storage, scope: { companyId: string }): Storage {
  // Lazy: the settings-backed storage answers kind and publicConfig from the driver it holds now, and throws when it holds none (storage
  // not set up, or set up with settings that cannot be used). Nothing is read here, so building this never throws; each async call that
  // needs the prefix reads it then and, without a driver, becomes a rejected promise that a caller's clean-up `.catch()` can absorb. The
  // prefix is also read from the same moment as the call, never from an older driver.
  const ownPrefix = () => publicPrefixFor(scope, storage.publicConfig);
  const ownPublic = (key: string) => {
    assertSafeKey(key);
    if (!key.startsWith(ownPrefix())) throw new StorageError('Object not found', 'not_found');
    return key;
  };
  const own = (key: string) => (assertCompanyKey(scope, key), key);
  const ownOrPublic = (key: string) => {
    assertSafeKey(key);
    return key.startsWith(ownPrefix()) ? key : own(key);
  };
  return {
    get kind() { return storage.kind; },
    get publicConfig() { return storage.publicConfig; },
    putObject: async (key, body, contentType) => storage.putObject(ownOrPublic(key), body, contentType),
    headObject: async (key) => storage.headObject(ownOrPublic(key)),
    getObject: async (key) => storage.getObject(own(key)),
    deleteObject: async (key) => storage.deleteObject(ownOrPublic(key)),
    presignGet: async (key, ttl) => storage.presignGet(own(key), ttl),
    publicUrl: (key) => storage.publicUrl(ownPublic(key)),
  };
}

// Template pack files and previews (the Qerr library, shared by every company): `packs/<packId>/<version>/files/<sha>.<ext>` and
// `packs/<packId>/<version>/previews/<sha>.jpg`, written only by the staff app when it publishes a version. They are not secret (every
// active company may read them) and never change, so their keys carry no random segment; they never sit under the public prefix (the
// staff panel and the database refuse a public prefix that starts with `packs/`).
export const PACK_PREFIX = 'packs/';
export const isPackKey = (key: string): boolean => key.startsWith(PACK_PREFIX);

// What the company app may do with pack keys: read them, check them and sign a link to them. Never write or delete one, and never reach
// a key outside `packs/` (a company's own keys go through storageForCompany).
export interface PackStorage {
  headObject(key: string): Promise<StoredObjectInfo>;
  getObject(key: string): Promise<Buffer>;
  presignGet(key: string, ttlSeconds: number): Promise<string>;
}
export function packStorage(storage: Storage): PackStorage {
  const pack = (key: string) => {
    assertSafeKey(key);
    if (!isPackKey(key)) throw new StorageError('Object not found', 'not_found');
    return key;
  };
  return {
    headObject: async (key) => storage.headObject(pack(key)),
    getObject: async (key) => storage.getObject(pack(key)),
    presignGet: async (key, ttl) => storage.presignGet(pack(key), ttl),
  };
}
