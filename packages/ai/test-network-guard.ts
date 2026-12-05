// The test network guard (packages/engine/testlib/network-guard.ts), imported first here as in every test file: it fails if a test
// could reach a service outside this machine, or see a real key.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import dns from 'node:dns';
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
