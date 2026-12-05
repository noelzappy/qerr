// No test reaches a service outside this machine (test-network-guard.ts, loaded before every file by vitest's setupFiles; this file
// does not import it, so it fails if the setup is not loaded). Here an AI provider is set
// up with the real AI library, nothing mocked: its calls go to the app's fetch, which refuses them, and even a call that skips the
// app's fetch is blocked, as is every other way out (a socket, SMTP, a name lookup). Real keys never reach a test.
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { aiImport, appRoot } from './engine/root.js';
import { handlerFor } from './jobs/handlers.js';
import { createMailer } from './mail.js';
import { getAiConfig } from './services/ai-config.js';
import { BLOCKED, scrubEnv } from './test-env.js';
import { seedBatch } from './testing-batches.js';
import { createTestApp, testConfig, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());
beforeEach(() => t.reset());

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

async function adminWithProvider() {
  const api = t.api(await t.signIn(await t.createUser('admin')));
  expect((await api.post('/api/settings/ai/providers', { name: 'Claude', kind: 'anthropic', model: 'm', apiKey: `sk-ant-test-${Math.random().toString(36).slice(2, 14)}`, tasks: ['draft', 'research', 'rewrite'] })).status).toBe(201);
  expect((await api.put('/api/settings/ai/budget', { monthlyBudgetUsd: 10 })).status).toBe(200);
  return api;
}

describe('an AI provider set up in a test, with the real AI library', () => {
  it("goes through the app's fetch, which refuses it: the reference analysis fails and nothing leaves the process", async () => {
    const api = await adminWithProvider();
    const form = new FormData();
    form.set('file', new File([new Uint8Array(PNG)], 'ref.png', { type: 'image/png' }));
    expect((await api.post('/api/settings/brand/references', form)).status).toBe(201);
    const job = t.jobs.enqueued.find((j) => j.name === 'analyse-reference')!;
    await expect(handlerFor('analyse-reference')(t.deps, job.payload as never)).rejects.toThrow(/Unexpected outbound request in a test/);
    expect(t.fetchCalls.map((c) => new URL(c.url).hostname)).toContain('api.anthropic.com');
    expect((await t.db.designReference.findFirstOrThrow()).status).not.toBe('ready');
  }, 30_000);

  it("an AI job's provider call shows in the app's fetch log (a rewrite job)", async () => {
    const api = await adminWithProvider();
    const owner = (await t.prisma.user.findFirstOrThrow()).id;
    const { posts } = await seedBatch(t, { id: owner }, { posts: [{ key: 'p1', status: 'draft', date: '2027-06-01' }] });
    const fact = (await t.db.vaultItem.create({ data: { companyId: t.company.id, kind: 'fact', title: 'A fact', body: 'Savings grew.', status: 'confirmed', rule: { create: { minGapDays: 30 } } } })).id;
    await t.db.post.update({ where: { id: posts[0]!.id }, data: { sources: [fact] } });
    expect((await api.post(`/api/posts/${posts[0]!.id}/rewrite`, { instruction: 'Shorter' })).status).toBeLessThan(300);
    const job = t.jobs.enqueued.at(-1)!;
    await handlerFor(job.name as never)(t.deps, job.payload as never).catch(() => undefined);
    expect(t.fetchCalls.map((c) => new URL(c.url).hostname)).toContain('api.anthropic.com');
  }, 30_000);

  it("a suggestion's provider call shows in the app's fetch log", async () => {
    const api = await adminWithProvider();
    const form = new FormData();
    form.set('file', new File([new Uint8Array(fs.readFileSync(path.join(appRoot()!, '..', '..', 'brands', 'demo', 'logos', 'logo-mark.png')))], 'mark.png', { type: 'image/png' }));
    const res = await api.post('/api/suggest/picture-description', form);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(t.fetchCalls.map((c) => new URL(c.url).hostname)).toContain('api.anthropic.com');
  }, 30_000);

  it("is given the app's fetch", async () => {
    await adminWithProvider();
    expect((await getAiConfig(t.scope, t.deps)).fetch).toBe(t.deps.fetchImpl);
  });

  it('is blocked even when called without any fetch of its own', async () => {
    await adminWithProvider();
    const { fetch: _f, ...config } = await getAiConfig(t.scope, t.deps);
    const { complete } = await aiImport<{ complete: (o: unknown) => Promise<unknown> }>();
    const err = await complete({ provider: config.providers[0], system: 's', messages: [{ role: 'user', content: 'hi' }], schema: { type: 'object' }, maxRetries: 0, sleep: async () => {} }).then(() => null, (e: Error) => e);
    expect(String(err?.message) + String((err as { cause?: Error })?.cause?.message)).toContain(BLOCKED);
  });
});

describe('every other way out', () => {
  it('global fetch answers only this machine', async () => {
    await expect(fetch('https://api.anthropic.com/v1/messages')).rejects.toThrow(BLOCKED);
    await expect(fetch('https://example.com/')).rejects.toThrow(BLOCKED);
  });

  it('a socket, a TLS connection and a name lookup outside this machine are refused', async () => {
    const socketError = await new Promise<Error>((resolve) => {
      const s = net.connect({ host: 'example.com', port: 443 });
      s.on('error', resolve);
      s.on('connect', () => { s.destroy(); resolve(new Error('connected')); });
    });
    expect(socketError.message).toContain(BLOCKED);
    await expect(dns.promises.lookup('example.com')).rejects.toThrow(BLOCKED);
  });

  it('an SMTP send to a mail server outside this machine fails at once', async () => {
    const mailer = createMailer(testConfig({ SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587' }));
    const started = Date.now();
    const err = await mailer.send({ to: 'a@example.test', subject: 's', text: 't' }).then(() => null, (e: Error) => e);
    expect(String(err?.message)).toContain(BLOCKED);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('a test never sees a real key or a proxy in the environment', () => {
    for (const name of Object.keys(process.env)) {
      expect(name).not.toMatch(/^(ZEPTOMAIL_|SMTP_|S3_|SEED_SECRETS|BUFFER)|_API_KEY$|^https?_proxy$/i);
    }
    const env: Record<string, string | undefined> = {
      ZEPTOMAIL_API_KEY: 'x', S3_SECRET_ACCESS_KEY: 'x', S3_BUCKET: 'b', SEED_SECRETS_B64: 'x', BUFFER_API_KEY: 'x', ANTHROPIC_API_KEY: 'x',
      OPENAI_API_KEY: 'x', BRAVE_SEARCH_API_KEY: 'x', TAVILY_API_KEY: 'x', EXA_API_KEY: 'x', SMTP_PASS: 'x', HTTPS_PROXY: 'http://127.0.0.1:44025',
      APP_ENCRYPTION_KEY: 'x', BETTER_AUTH_SECRET: 'x', STAFF_AUTH_SECRET: 'x', GH_TOKEN: 'x', CLOUDFLARE_API_TOKEN: 'x', POSTGRES_PASSWORD: 'x', SOME_ACCESS_KEY_ID: 'x',
      NODE_ENV: 'test', TEST_DB_NAME: 'kept',
    };
    expect([...scrubEnv(env)]).toEqual([44025]);
    expect(env).toEqual({ NODE_ENV: 'test', TEST_DB_NAME: 'kept' });
  });

  it('every DNS query is refused: callback and promise forms, reverse, the Resolver classes and lookupService', async () => {
    const refusedBy = (call: (cb: (err: Error | null) => void) => void) => new Promise<Error | null>((resolve) => call((err) => resolve(err)));
    for (const err of [
      await refusedBy((cb) => dns.resolve('example.com', cb)),
      await refusedBy((cb) => dns.resolve4('example.com', cb)),
      await refusedBy((cb) => dns.reverse('93.184.215.14', cb)),
      await refusedBy((cb) => new dns.Resolver().resolveTxt('example.com', cb)),
      await refusedBy((cb) => dns.lookupService('93.184.215.14', 443, cb)),
    ]) expect(String(err?.message)).toContain(BLOCKED);
    await expect(dns.promises.resolveMx('example.com')).rejects.toThrow(BLOCKED);
    await expect(dns.promises.reverse('93.184.215.14')).rejects.toThrow(BLOCKED);
    await expect(new dns.promises.Resolver().resolve4('example.com')).rejects.toThrow(BLOCKED);
  });

  it('only localhost, 127.0.0.1 and ::1 count as this machine: a name ending in .localhost does not', async () => {
    await expect(fetch('http://api.localhost:9/')).rejects.toThrow(BLOCKED);
    await expect(dns.promises.lookup('evil.localhost')).rejects.toThrow(BLOCKED);
  });
});
