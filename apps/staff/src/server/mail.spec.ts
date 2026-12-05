// The staff app's mail transport: a stalled SMTP server never holds a staff action for minutes.
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMailer, SMTP_LIMITS } from './mail.js';
import { staffTestConfig } from './testing.js';

const CONFIG = (extra: Record<string, string>) => staffTestConfig('postgresql://unused@127.0.0.1:1/unused', extra);

describe('a stalled SMTP server', () => {
  // A local server that takes the connection and then says nothing: the greeting never comes.
  let server: net.Server;
  let port = 0;
  const sockets: net.Socket[] = [];
  beforeAll(async () => {
    server = net.createServer((s) => { sockets.push(s); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('ends the send when the greeting never comes (the connection limits, not the overall bound)', async () => {
    const mailer = createMailer(CONFIG({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), MAIL_FROM: 'noreply@acmesavings.example' }), fetch, { connectionMs: 300, greetingMs: 300, socketMs: 300, sendMs: 60_000 });
    const started = Date.now();
    const err = await mailer.send({ to: 'a@example.test', subject: 's', text: 't' }).then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).not.toMatch(/did not finish the send/);
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 10_000);

  it('ends a send the server stalls in the middle of within the overall bound, though the socket limits are long', async () => {
    // A local server that greets and takes the sender and recipient, then never answers the message itself.
    const stalling = net.createServer((s) => {
      sockets.push(s);
      let inData = false;
      s.write('220 test ESMTP\r\n');
      s.on('data', (chunk) => {
        for (const line of chunk.toString('latin1').split('\r\n')) {
          if (inData || !line) continue;
          if (/^(EHLO|HELO)/i.test(line)) s.write('250 test\r\n');
          else if (/^(MAIL|RCPT)/i.test(line)) s.write('250 ok\r\n');
          else if (/^DATA/i.test(line)) { inData = true; s.write('354 go on\r\n'); }
        }
      });
    });
    await new Promise<void>((r) => stalling.listen(0, '127.0.0.1', r));
    try {
      const stallPort = (stalling.address() as net.AddressInfo).port;
      const mailer = createMailer(CONFIG({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(stallPort), MAIL_FROM: 'noreply@acmesavings.example' }), fetch, { connectionMs: 60_000, greetingMs: 60_000, socketMs: 60_000, sendMs: 500 });
      const started = Date.now();
      const err = await mailer.send({ to: 'a@example.test', subject: 's', text: 't' }).then(() => null, (e: Error) => e);
      expect(err?.message).toMatch(/did not finish the send within/);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => stalling.close(() => r()));
    }
  }, 10_000);

  it('has bounds of seconds, not minutes, by default', () => {
    expect(SMTP_LIMITS.sendMs).toBeLessThanOrEqual(60_000);
    expect(Math.max(SMTP_LIMITS.connectionMs, SMTP_LIMITS.greetingMs, SMTP_LIMITS.socketMs)).toBeLessThan(SMTP_LIMITS.sendMs);
  });
});
