// Loaded by vitest before every test file of apps/web and apps/staff (setupFiles in each vitest.config.ts), before any module of
// the app: no test may reach a service outside this machine, or read a real key from the environment.
//
//  - Every variable that could hold a real key or a real service's address (ZeptoMail, SMTP, S3, the seed secrets, Buffer, AI and
//    search keys, proxies) is removed from process.env. A test that needs one passes it to testConfig itself.
//  - globalThis.fetch answers only loopback addresses (127.0.0.0/8, ::1, localhost); anything else throws "network is blocked in
//    tests". A test that fakes a service injects its own fetch (t.setFetch, deps.fetchImpl, a mocked module) and never reaches this.
//  - Below fetch, every TCP or TLS connection (nodemailer's SMTP, node:http(s), the AI library's page reads) is refused unless it
//    goes to a loopback address, and never to the port of a proxy the environment named (which would forward it outside). Host
//    name lookups answer only for localhost.
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { BLOCKED, scrubEnv } from './test-env.js';

const proxyPorts = scrubEnv(process.env);

export function isLoopbackHost(host: string | undefined | null): boolean {
  if (host === undefined || host === null || host === '') return true; // Node's default is localhost
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h) || /^::ffff:127\.\d+\.\d+\.\d+$/.test(h);
}

const blocked = (what: string) => Object.assign(new Error(`${BLOCKED}: ${what}`), { code: 'ENETBLOCKED' });

// fetch
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (!isLoopbackHost(url.hostname) || proxyPorts.has(Number(url.port))) throw blocked(url.host);
  return realFetch(input, init);
}) as typeof fetch;

// TCP and TLS (tls.TLSSocket extends net.Socket)
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
  let first = args[0];
  if (Array.isArray(first)) first = first[0]; // Node's own normalised [options, callback]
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

// Name lookups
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
