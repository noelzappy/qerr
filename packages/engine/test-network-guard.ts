// The test network guard (packages/engine/testlib/network-guard.ts), imported first here as in every test file: it fails if a test
// could reach a service outside this machine, or see a real key.
import './testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import test from 'node:test';

const BLOCKED = 'network is blocked in tests';

test('fetch answers only this machine', async () => {
  await assert.rejects(fetch('https://api.anthropic.com/v1/messages'), (e: Error) => e.message.includes(BLOCKED));
  await assert.rejects(fetch('https://api.buffer.com'), (e: Error) => e.message.includes(BLOCKED));
});

test('a socket and a name lookup outside this machine are refused', async () => {
  const err = await new Promise<Error>((resolve) => {
    const s = net.connect({ host: 'example.com', port: 443 });
    s.on('error', resolve);
    s.on('connect', () => { s.destroy(); resolve(new Error('connected')); });
  });
  assert.ok(err.message.includes(BLOCKED), err.message);
  await assert.rejects(dns.promises.lookup('example.com'), (e: Error) => e.message.includes(BLOCKED));
});

test('no real key or proxy is in the environment', () => {
  for (const name of Object.keys(process.env)) assert.doesNotMatch(name, /^(ZEPTOMAIL_|SMTP_|S3_|SEED_SECRETS|BUFFER)|_API_KEY$|^https?_proxy$/i);
});

test('names like a key, a secret, a token or a password are gone too', () => {
  for (const name of Object.keys(process.env)) {
    assert.doesNotMatch(name, /_KEY$|_KEY_ID$|_SECRET$|_TOKEN$|_PASSWORD$|^APP_ENCRYPTION_KEY$|^BETTER_AUTH_SECRET$|^STAFF_AUTH_SECRET$/i);
  }
});

const refusedBy = (call: (cb: (err: Error | null) => void) => void) => new Promise<Error | null>((resolve) => call((err) => resolve(err)));

test('every DNS query is refused: callback and promise forms, reverse, the Resolver classes and lookupService', async () => {
  for (const err of [
    await refusedBy((cb) => dns.resolve('example.com', cb)),
    await refusedBy((cb) => dns.resolve4('example.com', cb)),
    await refusedBy((cb) => dns.resolveTxt('example.com', cb)),
    await refusedBy((cb) => dns.reverse('93.184.215.14', cb)),
    await refusedBy((cb) => new dns.Resolver().resolve4('example.com', cb)),
    await refusedBy((cb) => dns.lookupService('93.184.215.14', 443, cb)),
  ]) assert.ok(err?.message.includes(BLOCKED), String(err));
  await assert.rejects(dns.promises.resolveMx('example.com'), (e: Error) => e.message.includes(BLOCKED));
  await assert.rejects(dns.promises.reverse('93.184.215.14'), (e: Error) => e.message.includes(BLOCKED));
  await assert.rejects(new dns.promises.Resolver().resolve6('example.com'), (e: Error) => e.message.includes(BLOCKED));
  await assert.rejects(dns.promises.lookupService('93.184.215.14', 443), (e: Error) => e.message.includes(BLOCKED));
});

test('only localhost, 127.0.0.1 and ::1 count as this machine: a name ending in .localhost does not', async () => {
  await assert.rejects(fetch('http://api.localhost:9/'), (e: Error) => e.message.includes(BLOCKED));
  await assert.rejects(dns.promises.lookup('evil.localhost'), (e: Error) => e.message.includes(BLOCKED));
  await assert.rejects(fetch('http://127.0.0.2:9/'), (e: Error) => e.message.includes(BLOCKED));
});

test('every engine, AI and script test file loads the guard first, so a focused run is guarded too', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const groups: Array<[string, string]> = [['packages/engine', './testlib/network-guard.ts'], ['packages/ai', '../engine/testlib/network-guard.ts'], ['scripts', '../packages/engine/testlib/network-guard.ts']];
  const missing: string[] = [];
  let checked = 0;
  for (const [dir, spec] of groups) {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      if (!/^test(-.+)?\.ts$/.test(name)) continue;
      const first = fs.readFileSync(path.join(root, dir, name), 'utf8').split('\n').find((l) => l.startsWith('import '));
      checked++;
      if (!first?.startsWith(`import '${spec}';`)) missing.push(`${dir}/${name}`);
    }
  }
  assert.ok(checked > 60, `checked ${checked}`);
  assert.deepEqual(missing, []);
});
