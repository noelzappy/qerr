import net from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { logSecretsOf } from './config.js';
import { describeError, describeMailError, registerLogSecrets } from './log.js';
import { accountExistsEmail, devOutboxAllowed, escapeHtml, createMailer, SMTP_LIMITS, linkEmail, verificationEmail, waitlistApprovedEmail, waitlistDeclinedEmail, waitlistReceivedEmail } from './mail.js';
import { createTestApp, testConfig, type TestApp } from './testing.js';
import { holdStorageSecrets } from './storage/secrets.js';

const KEY = 'zepto-key-ABCDEF123456';
const zeptoConfig = (extra: Record<string, string> = {}) => testConfig({ ZEPTOMAIL_API_KEY: KEY, MAIL_FROM: 'noreply@acmesavings.example', ...extra });

function fakeFetch(status = 200, body = '{"message":"OK"}') {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

describe('transport selection', () => {
  it('uses ZeptoMail when its key is set, even if SMTP is set too', () => {
    expect(createMailer(zeptoConfig({ SMTP_HOST: 'smtp.example.test' })).kind).toBe('zeptomail');
  });
  it('uses SMTP when only SMTP is set', () => {
    expect(createMailer(testConfig({ SMTP_HOST: 'smtp.example.test' })).kind).toBe('smtp');
  });
  it('is off when nothing is set', () => {
    const m = createMailer(testConfig());
    expect(m).toMatchObject({ kind: 'none', enabled: false });
  });
  it('prints each message on the console instead on a developer\'s machine with no mail set up, so sign-up works there', async () => {
    const printed: string[] = [];
    const m = createMailer(testConfig({ NODE_ENV: 'development' }), undefined, undefined, (t) => { printed.push(t); });
    expect(m).toMatchObject({ kind: 'dev-outbox', enabled: true });
    await m.send({ to: 'ama@example.test', subject: 'Confirm your email', ...linkEmail({ intro: 'Choose a password.', link: 'http://localhost:3000/reset-password?token=abc', linkLabel: 'Choose' }) });
    expect(printed.join('')).toContain('http://localhost:3000/reset-password?token=abc');
    expect(printed.join('')).toContain('Confirm your email');
    // a real transport still wins
    expect(createMailer(testConfig({ NODE_ENV: 'development', SMTP_HOST: '127.0.0.1' })).kind).toBe('smtp');
  });
  it('never prints messages in production, in the tests, or on an address others can reach', () => {
    const printed: string[] = [];
    const print = (t: string) => { printed.push(t); };
    for (const env of [
      { NODE_ENV: 'production' },
      { NODE_ENV: 'test' },
      { NODE_ENV: 'development', APP_URL: 'https://qerr.example.com' },
      { NODE_ENV: 'development', APP_URL: 'http://192.168.1.20:3000' },
      { NODE_ENV: 'development', APP_URL: 'http://localhost.example.com' },
    ]) {
      expect(createMailer(testConfig(env), undefined, undefined, print)).toMatchObject({ kind: 'none', enabled: false });
    }
    expect(devOutboxAllowed({ nodeEnv: 'development', appUrl: 'http://127.0.0.1:3000' })).toBe(true);
    expect(devOutboxAllowed({ nodeEnv: 'development', appUrl: 'http://qerr.localhost:3000' })).toBe(true);
    expect(printed).toEqual([]);
  });
  it('needs MAIL_FROM with a ZeptoMail key', () => {
    expect(() => testConfig({ ZEPTOMAIL_API_KEY: KEY })).toThrow(/MAIL_FROM/);
  });
});

describe('ZeptoMail request', () => {
  it('accepts the key with the "Zoho-enczapikey" prefix pasted in and sends it once', async () => {
    const f = fakeFetch();
    await createMailer(zeptoConfig({ ZEPTOMAIL_API_KEY: `Zoho-enczapikey ${KEY}` }), f.impl).send({ to: 'ama@example.test', subject: 'Hi', text: 'plain' });
    expect(f.calls[0]!.init.headers).toMatchObject({ Authorization: `Zoho-enczapikey ${KEY}` });
  });

  it('posts the documented shape with the auth header', async () => {
    const f = fakeFetch();
    await createMailer(zeptoConfig({ MAIL_FROM_NAME: 'Acme Savings team' }), f.impl).send({ to: 'ama@example.test', toName: 'Ama', subject: 'Hello', text: 'plain', html: '<p>rich</p>' });
    expect(f.calls).toHaveLength(1);
    const { url, init } = f.calls[0]!;
    expect(url).toBe('https://api.zeptomail.com/v1.1/email');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Zoho-enczapikey ${KEY}` });
    expect(JSON.parse(String(init.body))).toEqual({
      from: { address: 'noreply@acmesavings.example', name: 'Acme Savings team' },
      to: [{ email_address: { address: 'ama@example.test', name: 'Ama' } }],
      subject: 'Hello', htmlbody: '<p>rich</p>', textbody: 'plain',
    });
  });

  it('defaults the sender name to the app\'s name (the platform mails for every company) and builds HTML from text when none is given', async () => {
    const f = fakeFetch();
    await createMailer(zeptoConfig(), f.impl).send({ to: 'a@example.test', subject: 's', text: 'a <b> & c' });
    const body = JSON.parse(String(f.calls[0]!.init.body));
    expect(body.from.name).toBe('Qerr');
    expect(body.htmlbody).toContain('a &lt;b&gt; &amp; c');
  });

  it('throws the status and a short excerpt on a non-2xx answer, without the key', async () => {
    const f = fakeFetch(401, `{"error":{"message":"Invalid key ${KEY}"}}${' x'.repeat(500)}`);
    const err = await createMailer(zeptoConfig(), f.impl).send({ to: 'a@example.test', subject: 's', text: 't' }).then(() => null, (e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain('HTTP 401');
    expect(err!.message).not.toContain(KEY);
    expect(err!.message.length).toBeLessThan(300);
  });

  it('masks the key when the network itself fails', async () => {
    const impl = (async () => { throw new Error(`connect failed for ${KEY}`); }) as unknown as typeof fetch;
    const err = await createMailer(zeptoConfig(), impl).send({ to: 'a@example.test', subject: 's', text: 't' }).then(() => null, (e: Error) => e);
    expect(err!.message).not.toContain(KEY);
  });
});

describe('HTML escaping', () => {
  it('escapes names, links and emails', () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'y'`)).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;');
    const { html, text } = linkEmail({ greeting: 'Hello <script>alert(1)</script>,', intro: 'Intro <b>', link: 'https://x.test/a?b=1&c="2"', linkLabel: '<i>go</i>' });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('<i>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('b=1&amp;c=&quot;2&quot;');
    expect(text).toContain('<script>'); // text parts are not HTML
  });

  it('does not make a clickable link from a non-http address', () => {
    expect(linkEmail({ intro: 'x', link: 'javascript:alert(1)', linkLabel: 'go' }).html).toContain('href="#"');
  });
});

describe('invites and resets when the send fails', () => {
  let t: TestApp;
  beforeAll(async () => { t = await createTestApp(); });
  afterAll(() => t.close());
  beforeEach(() => t.reset());

  it('still returns the link and says the email was not sent', async () => {
    t.mailer.fail = true;
    try {
      const admin = await t.createUser('admin');
      const editor = await t.createUser('editor', { name: '<script>alert(1)</script>' });
      const a = t.api(await t.signIn(admin));
      const inv = await a.post('/api/team/invites', { email: 'new@example.test', role: 'editor' });
      expect(inv.status).toBe(201);
      expect(inv.body).toMatchObject({ emailed: false, emailFailed: true });
      expect(inv.body.link).toContain('token=');
      expect(await t.prisma.invite.count()).toBe(1);
      // a reset asked for while mail fails answers as always, and gives no link to anyone
      const reset = await t.api().post('/api/auth/request-password-reset', { email: editor.email });
      expect(reset.status).toBe(200);
      expect(JSON.stringify(reset.body)).not.toMatch(/token=/);
    } finally {
      t.mailer.fail = false;
    }
  });

  it('puts escaped HTML in the invite and reset emails', async () => {
    const admin = await t.createUser('admin', { name: '<img src=x onerror=alert(1)>' });
    const editor = await t.createUser('editor', { name: '<script>alert(1)</script>' });
    const a = t.api(await t.signIn(admin));
    await a.post('/api/team/invites', { email: 'new@example.test', role: 'editor' });
    await t.api().post('/api/auth/request-password-reset', { email: editor.email });
    await new Promise((r) => setTimeout(r, 100));
    expect(t.mailer.sent).toHaveLength(2);
    for (const m of t.mailer.sent) expect(m.html).toBeTruthy();
    expect(t.mailer.sent[1]!.html).toContain('&lt;script&gt;');
    expect(t.mailer.sent[1]!.html).not.toContain('<script>');
    expect(t.mailer.sent[0]!.html).toContain('&lt;img src=x');
    expect(t.mailer.sent[0]!.html).not.toContain('<img');
  });
});

describe('logs of a failed send', () => {
  let t: TestApp;
  beforeAll(async () => { t = await createTestApp(); });
  afterAll(() => t.close());
  beforeEach(() => t.reset());
  afterEach(() => vi.restoreAllMocks());

  // Every line written to stdout, stderr or the console while `fn` runs, lower-cased.
  async function logsOf(fn: () => Promise<void>): Promise<string> {
    const lines: string[] = [];
    const grab = (chunk: unknown) => { lines.push(String(chunk)); return true; };
    vi.spyOn(process.stdout, 'write').mockImplementation(grab as typeof process.stdout.write);
    vi.spyOn(process.stderr, 'write').mockImplementation(grab as typeof process.stderr.write);
    for (const m of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    await fn();
    vi.restoreAllMocks();
    return lines.join('\n').toLowerCase();
  }
  // A mail server that refuses the recipient and repeats the address, in another case, as SMTP servers do.
  const refuseRecipient = () => vi.spyOn(t.mailer, 'send').mockImplementation(async (m) => {
    throw new Error(`550 5.1.1 <${m.to.toUpperCase()}>: Recipient address rejected (to ${m.to})`);
  });

  it('never write the recipient\'s address: reset request, sign-up (new and known address) and the waitlist email', async () => {
    const known = await t.createUser('editor', { email: 'known.person@example.test' });
    const loner = await t.createUser('editor', { company: null, email: 'loner.owner@example.test' });
    const cookies = await t.signIn(loner);
    const out = await logsOf(async () => {
      refuseRecipient();
      expect((await t.api().post('/api/auth/request-password-reset', { email: known.email })).status).toBe(200);
      expect((await t.api().post('/api/auth/sign-up/email', { name: 'Kim', email: known.email })).status).toBe(200);
      expect((await t.api().post('/api/auth/sign-up/email', { name: 'Kim', email: 'brand.new@example.test' })).status).toBe(200);
      expect((await t.api(cookies).post('/api/companies', { name: 'Waiting Co' })).status).toBe(201);
    });
    for (const event of ['auth.reset_mail_failed', 'signup.mail_failed', 'company.waitlist_mail_failed']) expect(out).toContain(event);
    expect(out).toContain('recipient address rejected');
    for (const local of ['known.person', 'brand.new', 'loner.owner']) expect(out).not.toContain(local);
    expect(out).not.toContain('example.test');
  });

  it('describeMailError masks a 200k-character message with no address quickly', () => {
    const started = performance.now();
    const d = describeMailError(new Error('a'.repeat(200_000)), ['some-secret-value']);
    expect(performance.now() - started).toBeLessThan(200);
    expect(d.message).toBe('a'.repeat(300));
  });

  it('describeMailError replaces an address before the message is cut, and the secrets it is given in any case', () => {
    const long = describeMailError(new Error(`${'x'.repeat(290)} <Some.Person@Example.Test> rejected`));
    expect(long.message.length).toBeLessThanOrEqual(300);
    expect(long.message.toLowerCase()).not.toContain('some.per');
    expect(describeMailError(new Error('echo: TOKEN-ABC123-XYZ'), ['token-abc123-xyz']).message).toBe('echo: [hidden]');
  });

  it('never write the reset token when the reset email fails, even if the provider echoes the message', async () => {
    const known = await t.createUser('editor', { email: 'token.person@example.test' });
    const out = await logsOf(async () => {
      vi.spyOn(t.mailer, 'send').mockImplementation(async (m) => { throw new Error(`422 could not send: ${m.text}`.toUpperCase()); });
      expect((await t.api().post('/api/auth/request-password-reset', { email: known.email })).status).toBe(200);
    });
    const row = await t.prisma.verification.findFirstOrThrow({ where: { identifier: { startsWith: 'reset-password:' } } });
    const token = row.identifier.slice('reset-password:'.length);
    expect(out).toContain('auth.reset_mail_failed');
    expect(out).not.toContain(token.toLowerCase());
  });

  it('describeMailError replaces any address and the secrets it is given', () => {
    const d = describeMailError(new Error('550 <Someone@Example.Test>: rejected; key abcdef123456'), ['abcdef123456']);
    expect(d.message).toBe('550 <[address]>: rejected; key [hidden]');
  });

  it('hide the mail keys, the storage secret and the encryption key in every logged error once the app has registered them', () => {
    const config = testConfig({
      ZEPTOMAIL_API_KEY: 'zepto-key-for-the-log-test', MAIL_FROM: 'noreply@example.test',
      SMTP_HOST: 'smtp.example.test', SMTP_PASS: 'smtp-pass-for-the-log-test',
    });
    // the storage secret comes from the staff panel's settings, held once decrypted (storage/settings.ts)
    holdStorageSecrets('s3-secret-for-the-log-test');
    const key = [...config.keyring.keys.values()][0]!.toString('base64');
    const secrets = ['zepto-key-for-the-log-test', 'smtp-pass-for-the-log-test', 's3-secret-for-the-log-test', config.authSecret, key];
    const message = `failed: ${secrets.join(' | ')}`;
    // the app registers its own config (createAppAndDeps): the auth secret is hidden without being passed
    expect(describeError(new Error(`x ${t.config.authSecret} y`)).message).toBe('x [hidden] y');
    registerLogSecrets(logSecretsOf(config));
    const logged = describeError(new Error(message)).message;
    for (const s of secrets) expect(logged).not.toContain(s);
    expect(logged).toBe(`failed: ${secrets.map(() => '[hidden]').join(' | ')}`);
  });

  it('hide the encryption keys exactly as written in the environment, current and old, padded or not', () => {
    // base64 with '+' and '/' in it, written without its padding: neither the padded nor the base64url form contains it
    const current = Buffer.alloc(32, 0xfb).toString('base64').replace(/=+$/, '');
    const old = Buffer.alloc(32, 0xff).toString('base64').replace(/=+$/, '');
    expect(current).toMatch(/[+/]/);
    const config = testConfig({ APP_ENCRYPTION_KEY: current, APP_ENCRYPTION_KEY_VERSION: '2', APP_ENCRYPTION_KEY_OLD: `1:${old}` });
    expect(config.keyring.keys.size).toBe(2);
    registerLogSecrets(logSecretsOf(config));
    const logged = describeError(new Error(`env: APP_ENCRYPTION_KEY=${current} APP_ENCRYPTION_KEY_OLD=1:${old}`)).message;
    expect(logged).not.toContain(current);
    expect(logged).not.toContain(old);
    expect(logged).toBe('env: APP_ENCRYPTION_KEY=[hidden] APP_ENCRYPTION_KEY_OLD=1:[hidden]');
  });
});

describe('sign-up and waitlist templates', () => {
  const hostile = '<img src=x onerror=alert(1)> & Co';
  it('escape every value a person typed in the HTML, and keep it whole in the text', () => {
    for (const m of [
            waitlistReceivedEmail({ appName: 'Qerr', name: hostile, companyName: hostile }),
      waitlistApprovedEmail({ appName: 'Qerr', name: hostile, companyName: hostile, link: 'https://app.example/' }),
      waitlistDeclinedEmail({ appName: 'Qerr', name: hostile, companyName: hostile }),
    ]) {
      expect(m.html).not.toContain('<img');
      expect(m.html).toContain('&lt;img src=x onerror=alert(1)&gt; &amp; Co');
      expect(m.text).toContain(hostile);
      expect(m.subject.length).toBeGreaterThan(0);
    }
  });

  it('leave the name typed at sign-up out of the emails sent to an address nobody has confirmed', () => {
    expect(verificationEmail({ appName: 'Qerr', link: 'https://app.example/reset-password?token=t&welcome=1' }).text).not.toMatch(/Hello [^,]/);
    expect(accountExistsEmail({ appName: 'Qerr', link: 'https://app.example/login' }).text).not.toMatch(/Hello [^,]/);
  });

  it('name the company in the waitlist emails', () => {
    expect(waitlistReceivedEmail({ appName: 'Qerr', name: 'Sam', companyName: 'Acme' }).text).toContain('Acme');
    expect(waitlistApprovedEmail({ appName: 'Qerr', name: 'Sam', companyName: 'Acme', link: 'https://app.example/' }).subject).toContain('Acme');
    expect(waitlistDeclinedEmail({ appName: 'Qerr', name: 'Sam', companyName: 'Acme' }).text).toContain('Acme');
  });
});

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
    const mailer = createMailer(testConfig({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), MAIL_FROM: 'noreply@acmesavings.example' }), fetch, { connectionMs: 300, greetingMs: 300, socketMs: 300, sendMs: 60_000 });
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
      const mailer = createMailer(testConfig({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(stallPort), MAIL_FROM: 'noreply@acmesavings.example' }), fetch, { connectionMs: 60_000, greetingMs: 60_000, socketMs: 60_000, sendMs: 500 });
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
