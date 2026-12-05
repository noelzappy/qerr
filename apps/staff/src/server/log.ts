// One JSON line per event on stdout/stderr. Callers pass plain fields; nothing here is meant for secrets.
// Copied from apps/web/src/server/log.ts (the staff app imports nothing from apps/web).
import { storageSecrets } from './storage/secrets.js';

export type LogFn = (event: string, fields?: Record<string, unknown>) => void;

const write = (stream: NodeJS.WriteStream, level: string): LogFn => (event, fields = {}) => {
  stream.write(`${JSON.stringify({ at: new Date().toISOString(), level, app: 'staff', event, ...fields })}\n`);
};

export const logger = { info: write(process.stdout, 'info'), warn: write(process.stderr, 'warn'), error: write(process.stderr, 'error') };

// Error text for logs: type and code, and a message with known secrets removed and cut short. `mail` (describeMailError) also hides
// the given secrets in any letter case and replaces every email address, all before the message is cut, so no part of one is left.
export function describeError(err: unknown, secrets: string[] = [], options: { mail?: boolean } = {}): { name: string; code?: string; message: string } {
  const e = err as { name?: string; code?: unknown; message?: unknown };
  // Cut long text first (only the first 300 characters are kept anyway): the masking below must never be slow on a huge message.
  let message = String(e?.message ?? err ?? '').slice(0, 4000);
  // The storage key id and secret saved in the Storage page are always masked (storage/secrets.ts), whatever the caller passes.
  for (const s of [...new Set([...storageSecrets(), ...secrets])].sort((a, b) => b.length - a.length)) if (s && s.length >= 6) message = message.split(s).join('[hidden]');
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
