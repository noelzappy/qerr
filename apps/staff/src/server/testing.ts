// Test helpers for the staff app. The staff app shares the company app's database, so a spec first builds the company app with
// apps/web's createTestApp (which migrates the test database and empties it, staff tables included), then this app on the same
// database:
//
//   const web = await createTestApp();                         // apps/web/src/server/testing.ts
//   const s = await createStaffTestApp({ databaseUrl: testDatabaseUrl() });
//   beforeEach(async () => { await web.reset(); s.reset(); });
//   const staff = await s.createStaff();                       // { id, email, name, password }
//   const cookies = await s.signIn(staff);                     // a Cookie header from a real sign-in
//   const res = await s.api(cookies).get('/api/me');
import { createStaffCreator } from '../../scripts/create-staff.js';
import { createStaffApp } from './app.js';
import { loadConfig, type StaffConfig } from './config.js';
import { createPrisma } from './db.js';
import { createFakeMailer } from './mail.js';
import { createMemoryStorage } from './storage/memory.js';
import type { PackGate, RunLimits } from './services/pack-publish.js';
import type { Storage } from './storage/types.js';
import type { PrismaClient } from '@prisma/client';

export const STAFF_TEST_URL = 'http://localhost:3001';
export const STAFF_TEST_ORIGIN = STAFF_TEST_URL;
const STAFF_TEST_PASSWORD = 'staff correct horse battery';

export function staffTestConfig(databaseUrl: string, overrides: Record<string, string | undefined> = {}): StaffConfig {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    STAFF_URL: STAFF_TEST_URL,
    STAFF_AUTH_SECRET: 'staff-test-secret-staff-test-secret-0987654321',
    // The company app's test secret (apps/web testing.ts), given so the equal-secret check runs as it does in a deployment.
    BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-123456',
    // The company app's test key (apps/web testing.ts: 32 bytes of 0x01..), so each app reads what the other encrypted.
    APP_ENCRYPTION_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64'),
    APP_URL: 'http://localhost:3000',
    RATE_LIMIT: 'off',
    ...overrides,
  });
}

export interface StaffApiResult {
  status: number;
  body: any;
  headers: Headers;
}

export interface TestStaff {
  id: string;
  email: string;
  name: string;
  password: string;
}

// `storage`: what deps.storage is (default an in-memory storage); a spec of the Storage page passes the settings-backed one.
// `packRunLimits`: the time caps of a pack run (short ones to test them).
export async function createStaffTestApp(options: { databaseUrl: string; config?: Record<string, string | undefined>; mailEnabled?: boolean; packGate?: PackGate; packRunLimits?: RunLimits; storage?: (prisma: PrismaClient, config: StaffConfig) => Storage }) {
  const config = staffTestConfig(options.databaseUrl, options.config);
  const prisma = createPrisma(config.databaseUrl);
  // Records what would have been sent (mailer.sent); mailer.fail makes every send throw.
  const mailer = createFakeMailer(options.mailEnabled ?? true);
  // An in-memory storage (storage.objects holds what was written); no disk, no network.
  const storage = createMemoryStorage();
  const { app, deps } = createStaffApp({ prisma, config, mailer, storage: options.storage ? options.storage(prisma, config) : storage, now: () => new Date(), ...(options.packGate ? { packGate: options.packGate } : {}), ...(options.packRunLimits ? { packRunLimits: options.packRunLimits } : {}) });
  const creator = createStaffCreator(prisma);
  let counter = 0;

  function api(cookies?: string, extra: Record<string, string> = {}) {
    async function call(method: string, url: string, body?: unknown): Promise<StaffApiResult> {
      const headers: Record<string, string> = { origin: STAFF_TEST_ORIGIN, ...extra };
      if (cookies) headers.cookie = cookies;
      let payload: string | undefined;
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
      const res = await app.request(url, { method, headers, body: payload });
      const text = await res.text();
      let parsed: any = text;
      try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
      return { status: res.status, body: parsed, headers: res.headers };
    }
    return {
      get: (url: string) => call('GET', url),
      post: (url: string, body?: unknown) => call('POST', url, body ?? {}),
      put: (url: string, body?: unknown) => call('PUT', url, body ?? {}),
    };
  }

  async function createStaff(overrides: Partial<Pick<TestStaff, 'email' | 'name' | 'password'>> = {}): Promise<TestStaff> {
    counter += 1;
    const email = overrides.email ?? `staff${counter}-${Math.random().toString(36).slice(2, 8)}@qerr.test`;
    const name = overrides.name ?? `Staff ${counter}`;
    const password = overrides.password ?? STAFF_TEST_PASSWORD;
    const made = await creator.create({ email, name, password });
    return { id: made.id, email: made.email, name, password };
  }

  async function signInRaw(user: Pick<TestStaff, 'email' | 'password'>, origin = STAFF_TEST_ORIGIN): Promise<Response> {
    return app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
  }

  async function signIn(user: Pick<TestStaff, 'email' | 'password'>): Promise<string> {
    const res = await signInRaw(user);
    if (res.status !== 200) throw new Error(`Staff test sign-in failed with status ${res.status}`);
    return cookieHeader(res);
  }

  return {
    app, deps, prisma, config, mailer, storage, api, createStaff, signIn, signInRaw,
    reset: () => { deps.limits.clear(); deps.packGateCache.clear(); storage.objects.clear(); mailer.sent.length = 0; mailer.fail = false; },
    close: async () => { await prisma.$disconnect(); },
  };
}

// 'name=value; name2=value2' from a response's Set-Cookie headers.
export function cookieHeader(res: Response): string {
  return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
