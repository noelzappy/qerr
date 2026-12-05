// Loaded before the engine's, the AI library's and the scripts' tests: each test file imports it first (a focused
// `node --test test-x.ts` is guarded too; test-network-guard.ts checks every file does), and the test scripts pass it to --import.
// No test reaches a service outside this machine or reads a real key.
// Standard library only. The same rules as the web app's test guard (apps/web/src/server/test-network-guard.ts):
//  - every key, mail, storage, seed, Buffer, AI or search variable, anything named like a key, secret, token or password, and every
//    proxy variable is removed from process.env;
//  - globalThis.fetch answers only this machine (localhost, 127.0.0.1, ::1) and throws "network is blocked in tests" for anything
//    else (a test that fakes a service passes its own fetch);
//  - every TCP or TLS connection (node:http(s), Chrome's DevTools socket aside, which is loopback or a pipe) goes only to this
//    machine, never to a proxy's port; name lookups answer only for localhost; every DNS query (resolve*, reverse, Resolver) is refused.
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

export const BLOCKED = 'network is blocked in tests';

// Every key, mail, storage, seed, Buffer, AI or search variable, and anything named like a key, a secret, a token or a password
// (APP_ENCRYPTION_KEY, BETTER_AUTH_SECRET, STAFF_AUTH_SECRET, GH_TOKEN, SMTP_PASS ...). A test that needs one sets its own value.
const SECRET_ENV = /^(ZEPTOMAIL_|SMTP_|S3_|SEED_|BUFFER|OPENAI|ANTHROPIC|GEMINI|MISTRAL|GROQ|DEEPSEEK|OPENROUTER|XAI_|BRAVE_|TAVILY_|EXA_|SERP|PERPLEXITY|AWS_|MAIL_)|_KEY$|_KEY_ID$|_SECRET$|_SECRETS$|_TOKEN$|_PASSWORD$|_PASS$|_B64$/i;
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
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '::ffff:127.0.0.1';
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
// Every other DNS call asks a name server, so it is refused whatever the name: resolve*, reverse (callback and promise forms, and the
// Resolver classes of both); lookupService only for a loopback address.
const DNS_QUERY = /^(resolve\w*|reverse)$/;
function blockQueries(target: Record<string, unknown>, promises: boolean): void {
  for (const name of Object.keys(target)) {
    if (!DNS_QUERY.test(name) || typeof target[name] !== 'function') continue;
    target[name] = promises
      ? async (what: unknown) => { throw blocked(String(what)); }
      : (what: unknown, ...rest: unknown[]) => {
        const cb = rest[rest.length - 1];
        if (typeof cb !== 'function') throw blocked(String(what));
        process.nextTick(() => (cb as (e: Error) => void)(blocked(String(what))));
      };
  }
}
function blockedResolver<T extends new (...a: any[]) => object>(Real: T, promises: boolean): T {
  return class extends Real {
    constructor(...args: any[]) {
      super(...args);
      const names = Object.getOwnPropertyNames(Real.prototype).filter((n) => DNS_QUERY.test(n));
      const own = Object.fromEntries(names.map((n) => [n, (this as unknown as Record<string, unknown>)[n]]));
      blockQueries(own, promises);
      Object.assign(this, own);
    }
  };
}
blockQueries(dns as unknown as Record<string, unknown>, false);
blockQueries(dns.promises as unknown as Record<string, unknown>, true);
(dns as { Resolver: unknown }).Resolver = blockedResolver(dns.Resolver, false);
(dns.promises as { Resolver: unknown }).Resolver = blockedResolver(dns.promises.Resolver, true);
const realLookupService = dns.lookupService;
dns.lookupService = function guardedLookupService(address: string, port: number, cb: (...a: unknown[]) => void) {
  if (!isLoopbackHost(address)) { process.nextTick(() => cb(blocked(address))); return; }
  return realLookupService.call(dns, address, port, cb as never);
} as typeof dns.lookupService;
const realPromisesLookupService = dns.promises.lookupService;
dns.promises.lookupService = (async (address: string, port: number) => {
  if (!isLoopbackHost(address)) throw blocked(address);
  return realPromisesLookupService.call(dns.promises, address, port);
}) as typeof dns.promises.lookupService;

syncBuiltinESMExports();
