// One JSON line per event on stdout/stderr. Callers pass plain fields; nothing here is meant for secrets or links that sign
// someone in. (The development mail outbox in mail.ts prints messages with their links, on a developer's machine only.)
import { storageSecrets } from './storage/secrets.js';

export type LogFn = (event: string, fields?: Record<string, unknown>) => void;

export interface Logger {
  info: LogFn;
  warn: LogFn;
  error: LogFn;
}

const write = (level: string, stream: NodeJS.WriteStream) => (event: string, fields: Record<string, unknown> = {}) => {
  stream.write(`${JSON.stringify({ at: new Date().toISOString(), level, event, ...fields })}\n`);
};

export const logger: Logger = {
  info: write('info', process.stdout),
  warn: write('warn', process.stderr),
  error: write('error', process.stderr),
};


// The deployment's own secrets, masked in every describeError whatever its caller passes (registerLogSecrets, from
// createAppAndDeps with logSecretsOf(config)): the auth secret, the mail keys and the encryption keys; and the storage key id and
// secret from the staff panel's settings, held by storage/secrets.ts once they are decrypted (read on every call: they come later).
const registered = new Set<string>();

export function registerLogSecrets(secrets: Iterable<string | null | undefined>): void {
  for (const s of secrets) if (s && s.length >= 6) registered.add(s);
}

// Error text for logs: type and code, and a message with known secrets removed and cut short. `mail` (describeMailError) also hides
// the given secrets in any letter case and replaces every email address, all before the message is cut, so no part of one is left.
export function describeError(err: unknown, secrets: string[] = [], options: { mail?: boolean } = {}): { name: string; code?: string; message: string } {
  const e = err as { name?: string; code?: unknown; message?: unknown };
  // Cut long text first (only the first 300 characters are kept anyway): the masking below must never be slow on a huge message.
  let message = String(e?.message ?? err ?? '').slice(0, 4000);
  // longest first, so a secret that contains another is hidden whole
  const all = [...new Set([...registered, ...storageSecrets(), ...secrets])].sort((a, b) => b.length - a.length);
  for (const s of all) if (s && s.length >= 6) message = message.split(s).join('[hidden]');
  if (options.mail) {
    for (const s of secrets) if (s && s.length >= 6) message = message.replace(new RegExp(escapeRegExp(s), 'gi'), '[hidden]');
    message = message.replace(EMAIL_ADDRESS, '[address]');
  }
  return { name: e?.name ?? 'Error', code: typeof e?.code === 'string' ? e.code : undefined, message: message.slice(0, 300) };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Anything shaped like an email address. A mail server's refusal often repeats the recipient ("550 <a@b>: Recipient address
// rejected"), and an address is personal data that has no place in a log.
const EMAIL_ADDRESS = /[^\s<>()[\]"',;:@]+@[^\s<>()[\]"',;:@]+/g;

/** describeError for a failed send: the given secrets hidden in any case and every email address replaced, before the cut. */
export function describeMailError(err: unknown, secrets: string[] = []): { name: string; code?: string; message: string } {
  return describeError(err, secrets, { mail: true });
}

// A request path for the log, with bearer tokens in it replaced: an invite token (/api/invites/<token>, not /accept) and a
// password reset token (/api/auth/reset-password/<token>, /reset-password/<token>, /accept-invite/<token>).
export function redactPath(pathname: string): string {
  return pathname
    .replace(/^(\/api\/invites\/)(?!accept$)[^/]+/, '$1[token]')
    .replace(/^((?:\/api\/auth)?\/reset-password\/)[^/]+/, '$1[token]')
    .replace(/^(\/accept-invite\/)[^/]+/, '$1[token]');
}
