// One JSON line per event on stdout/stderr. Callers pass plain fields; nothing here is meant for secrets.
// Copied from apps/web/src/server/log.ts (the staff app imports nothing from apps/web).
export type LogFn = (event: string, fields?: Record<string, unknown>) => void;

const write = (stream: NodeJS.WriteStream, level: string): LogFn => (event, fields = {}) => {
  stream.write(`${JSON.stringify({ at: new Date().toISOString(), level, app: 'staff', event, ...fields })}\n`);
};

export const logger = { info: write(process.stdout, 'info'), warn: write(process.stderr, 'warn'), error: write(process.stderr, 'error') };

// Error text for logs: type and code, and a message with known secrets removed and cut short.
export function describeError(err: unknown, secrets: string[] = []): { name: string; code?: string; message: string } {
  const e = err as { name?: string; code?: unknown; message?: unknown };
  let message = String(e?.message ?? err ?? '');
  for (const s of secrets) if (s && s.length >= 6) message = message.split(s).join('[hidden]');
  return { name: e?.name ?? 'Error', code: typeof e?.code === 'string' ? e.code : undefined, message: message.slice(0, 300) };
}
