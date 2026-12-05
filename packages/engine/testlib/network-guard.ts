// Loaded before the engine's and the AI library's tests (`node --test --import ./testlib/network-guard.ts`, and
// `--import ../engine/testlib/network-guard.ts` in packages/ai): no test reaches a service outside this machine or reads a real key.
// Standard library only. The same rules as the web app's test guard (apps/web/src/server/test-network-guard.ts):
//  - every key, mail, storage, seed, Buffer, AI or search variable and every proxy variable is removed from process.env;
//  - globalThis.fetch answers only loopback addresses and throws "network is blocked in tests" for anything else (a test that fakes
//    a service passes its own fetch);
//  - every TCP or TLS connection (node:http(s), Chrome's DevTools socket aside, which is loopback or a pipe) goes only to a loopback
//    address, never to a proxy's port; name lookups answer only for localhost.
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

export const BLOCKED = 'network is blocked in tests';

const SECRET_ENV = /^(ZEPTOMAIL_|SMTP_|S3_|SEED_|BUFFER|OPENAI|ANTHROPIC|GEMINI|MISTRAL|GROQ|DEEPSEEK|OPENROUTER|XAI_|BRAVE_|TAVILY_|EXA_|SERP|PERPLEXITY|AWS_|MAIL_)|_API_KEY$|_SECRET_ACCESS_KEY$/i;
const PROXY_ENV = /^(https?_proxy|all_proxy|global_agent_https?_proxy|npm_config_(https_)?proxy)$/i;

const proxyPorts = new Set<number>();
for (const name of Object.keys(process.env)) {
  if (PROXY_ENV.test(name)) {
    try { const u = new URL(process.env[name] as string); proxyPorts.add(Number(u.port || (u.protocol === 'https:' ? 443 : 80))); } catch { /* not a URL */ }
    delete process.env[name];
  } else if (SECRET_ENV.test(name)) {
    delete process.env[name];
  }
}

export function isLoopbackHost(host: string | undefined | null): boolean {
  if (host === undefined || host === null || host === '') return true;
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h) || /^::ffff:127\.\d+\.\d+\.\d+$/.test(h);
}

const blocked = (what: string) => Object.assign(new Error(`${BLOCKED}: ${what}`), { code: 'ENETBLOCKED' });

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (!isLoopbackHost(url.hostname) || proxyPorts.has(Number(url.port))) throw blocked(url.host);
  return realFetch(input, init);
}) as typeof fetch;

const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  let host: string | undefined;
  let port: number | undefined;
  let path: string | undefined;
  if (first && typeof first === 'object') {
    const o = first as { host?: string; port?: number | string; path?: string };
    host = o.host; port = o.port === undefined ? undefined : Number(o.port); path = o.path;
  } else if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
    port = Number(first); host = typeof args[1] === 'string' ? args[1] : undefined;
  } else if (typeof first === 'string') {
    path = first;
  }
  if (!path && (!isLoopbackHost(host) || (port !== undefined && proxyPorts.has(port)))) {
    process.nextTick(() => this.destroy(blocked(`${host ?? ''}:${port ?? ''}`)));
    return this;
  }
  return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;

const realLookup = dns.lookup;
dns.lookup = function guardedLookup(hostname: string, ...rest: unknown[]) {
  if (!isLoopbackHost(hostname)) {
    const cb = rest[rest.length - 1];
    if (typeof cb === 'function') { process.nextTick(() => (cb as (e: Error) => void)(blocked(hostname))); return; }
    throw blocked(hostname);
  }
  return (realLookup as (...a: unknown[]) => unknown).apply(dns, [hostname, ...rest]);
} as typeof dns.lookup;
const realPromisesLookup = dns.promises.lookup;
dns.promises.lookup = (async (hostname: string, ...rest: unknown[]) => {
  if (!isLoopbackHost(hostname)) throw blocked(hostname);
  return (realPromisesLookup as (...a: unknown[]) => Promise<unknown>).apply(dns.promises, [hostname, ...rest]);
}) as typeof dns.promises.lookup;
for (const name of ['resolve', 'resolve4', 'resolve6', 'resolveAny'] as const) {
  (dns.promises as unknown as Record<string, unknown>)[name] = async (hostname: string) => { throw blocked(hostname); };
}

syncBuiltinESMExports();
