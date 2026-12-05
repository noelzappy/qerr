// Email. ZeptoMail (HTTP API) is the primary transport; SMTP through nodemailer is an optional alternative and loses
// if both are set. With neither, `enabled` is false and the team page shows invite and reset links to copy, except on a
// developer's machine (NODE_ENV=development and an APP_URL on localhost), where the dev outbox prints each message on the console
// instead, so sign-up works there without a mail server. Never in production or on any other address.
import nodemailer from 'nodemailer';
import type { AppConfig } from './config.js';

export interface MailMessage {
  to: string;
  toName?: string;
  subject: string;
  text: string;
  // Built with linkEmail(), which escapes every value. Omit to send text only.
  html?: string;
}

export interface Mailer {
  enabled: boolean;
  kind: 'zeptomail' | 'smtp' | 'dev-outbox' | 'none';
  send(message: MailMessage): Promise<void>;
}

export const escapeHtml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// The plain-text and HTML forms of a short message with one link. Every interpolated value is escaped for HTML.
export function linkEmail(parts: { greeting?: string; intro: string; link: string; linkLabel: string; outro?: string }): { text: string; html: string } {
  const text = [parts.greeting, parts.intro, parts.link, parts.outro].filter(Boolean).join('\n\n');
  const safeLink = /^https?:\/\//i.test(parts.link) ? escapeHtml(parts.link) : '#';
  const p = (s?: string) => (s ? `<p style="margin:0 0 16px">${escapeHtml(s)}</p>` : '');
  const html = `<!doctype html><html lang="en-GB"><body style="font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;line-height:1.5">${p(parts.greeting)}${p(parts.intro)}<p style="margin:0 0 16px"><a href="${safeLink}">${escapeHtml(parts.linkLabel)}</a></p><p style="margin:0 0 16px;font-size:13px;color:#555">If the button does not work, copy this address into your browser: ${escapeHtml(parts.link)}</p>${p(parts.outro)}</body></html>`;
  return { text, html };
}

// The invitation to join a company: names the company and the role, and carries the one-time link (never a key or secret).
export function inviteEmail(
  company: { name: string },
  role: 'admin' | 'editor',
  link: string,
  inviter?: { name?: string | null } | null,
): { subject: string; text: string; html: string } {
  const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const name = oneLine(company.name);
  const as = role === 'admin' ? 'an admin' : 'an editor';
  const by = inviter?.name ? `${oneLine(inviter.name)} has invited you` : 'You have been invited';
  return {
    subject: `Join ${name} as ${as}`,
    ...linkEmail({
      intro: `${by} to join ${name} as ${as}. The link works once, within 7 days. If you already have an account, sign in with this email address to accept.`,
      link,
      linkLabel: `Join ${name}`,
    }),
  };
}

// The plain-text and HTML forms of a short message without a link. Every value is escaped for HTML.
export function textEmail(parts: { greeting?: string; paragraphs: string[] }): { text: string; html: string } {
  const all = [parts.greeting, ...parts.paragraphs].filter((x): x is string => Boolean(x));
  const html = `<!doctype html><html lang="en-GB"><body style="font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;line-height:1.5">${all.map((s) => `<p style="margin:0 0 16px">${escapeHtml(s)}</p>`).join('')}</body></html>`;
  return { text: all.join('\n\n'), html };
}

// Sign-up and the waitlist. Each returns a message for mailer.send(). Task 16 (the staff app) sends the approved and declined ones.
type Composed = Pick<MailMessage, 'subject' | 'text' | 'html'>;

// Sign-up's email: confirming the address and choosing the password are one step (the link is a password-reset token, see
// auth.ts). No name: whoever signs up types it, and it would go to any address under our sender.
export function verificationEmail(p: { appName: string; link: string }): Composed {
  return {
    subject: `Confirm your email for ${p.appName}`,
    ...linkEmail({
      greeting: 'Hello,',
      intro: `Someone signed up to ${p.appName} with this email address. If it was you, choose your password with this link to confirm the address and finish making your account. The link works for one hour.`,
      link: p.link,
      linkLabel: 'Confirm and choose a password',
      outro: 'If it was not you, ignore this email: nobody can use the account without this link.',
    }),
  };
}

// Sent instead when someone signs up with an address that already has a confirmed account, so the person who owns the address
// learns of it and the sign-up form answers the same either way. No name, for the same reason as above.
export function accountExistsEmail(p: { appName: string; link: string }): Composed {
  return {
    subject: `You already have a ${p.appName} account`,
    ...linkEmail({
      greeting: 'Hello,',
      intro: `Someone tried to sign up to ${p.appName} with this email address, which already has an account. If it was you, sign in instead.`,
      link: p.link,
      linkLabel: 'Sign in',
      outro: 'If you forgot your password, use "Forgot your password?" on the sign-in page. If it was not you, ignore this email: nothing has changed.',
    }),
  };
}

export function waitlistReceivedEmail(p: { appName: string; name: string; companyName: string }): Composed {
  return {
    subject: `${p.companyName} is on the ${p.appName} waitlist`,
    ...textEmail({
      greeting: `Hello ${p.name},`,
      paragraphs: [
        `We have your request to use ${p.appName} for ${p.companyName}. The ${p.appName} team looks at each new company before it can start.`,
        'We will email you when it is approved. Until then you can sign in to see where it stands.',
      ],
    }),
  };
}

export function waitlistApprovedEmail(p: { appName: string; name: string; companyName: string; link: string }): Composed {
  return {
    subject: `${p.companyName} is ready on ${p.appName}`,
    ...linkEmail({
      greeting: `Hello ${p.name},`,
      intro: `Good news: ${p.companyName} has been approved. Sign in to set up your brand and start making posts.`,
      link: p.link,
      linkLabel: `Open ${p.appName}`,
    }),
  };
}

export function waitlistDeclinedEmail(p: { appName: string; name: string; companyName: string }): Composed {
  return {
    subject: `About ${p.companyName} on ${p.appName}`,
    ...textEmail({
      greeting: `Hello ${p.name},`,
      paragraphs: [
        `Thank you for your interest in ${p.appName}. We are not able to open an account for ${p.companyName} at the moment.`,
        'If you think this is a mistake, reply to this email and tell us more about the company.',
      ],
    }),
  };
}

const ZEPTO_URL = 'https://api.zeptomail.com/v1.1/email';

function createZeptoMailer(zepto: NonNullable<AppConfig['zepto']>, fetchImpl: typeof fetch): Mailer {
  const mask = (s: string) => s.split(zepto.apiKey).join('[hidden]');
  return {
    enabled: true,
    kind: 'zeptomail',
    async send(message) {
      let res: Response;
      try {
        res = await fetchImpl(ZEPTO_URL, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Zoho-enczapikey ${zepto.apiKey}` },
          body: JSON.stringify({
            from: { address: zepto.from, name: zepto.fromName },
            to: [{ email_address: { address: message.to, name: message.toName ?? message.to } }],
            subject: message.subject,
            htmlbody: message.html ?? `<pre style="font-family:inherit">${escapeHtml(message.text)}</pre>`,
            textbody: message.text,
          }),
          signal: AbortSignal.timeout(20_000),
        });
      } catch (e) {
        throw new Error(mask(`ZeptoMail could not be reached: ${(e as Error).message}`));
      }
      if (!res.ok) {
        const excerpt = mask((await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200));
        throw new Error(`ZeptoMail refused the message: HTTP ${res.status}${excerpt ? ` ${excerpt}` : ''}`);
      }
    },
  };
}

// How long an SMTP send may take, so a stalled mail server never holds a request (a staff approval, a sign-up) for minutes:
// connecting, the server's greeting, any silence on the socket, and the whole send end with an error after these.
export const SMTP_LIMITS = { connectionMs: 10_000, greetingMs: 10_000, socketMs: 15_000, sendMs: 30_000 };

// A development server on this machine only: NODE_ENV=development (never production, never the tests) and an APP_URL on a loopback
// host, so a server that others can reach never prints sign-in links.
export function devOutboxAllowed(config: Pick<AppConfig, 'nodeEnv' | 'appUrl'>): boolean {
  if (config.nodeEnv !== 'development') return false;
  let host: string;
  try { host = new URL(config.appUrl).hostname; } catch { return false; }
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
}

// Prints each message, with its link, on the console. For local development without a mail server; see devOutboxAllowed.
function createDevOutbox(print: (text: string) => void): Mailer {
  return {
    enabled: true,
    kind: 'dev-outbox',
    async send(message) {
      print(['', '---- dev outbox: not sent, no mail server is set up (development only) ----', `To: ${message.to}`, `Subject: ${message.subject}`, '', message.text, '---- end ----', ''].join('\n'));
    },
  };
}

export function createMailer(
  config: AppConfig,
  fetchImpl: typeof fetch = fetch,
  limits: typeof SMTP_LIMITS = SMTP_LIMITS,
  print: (text: string) => void = (text) => { process.stdout.write(text); },
): Mailer {
  if (config.zepto) return createZeptoMailer(config.zepto, fetchImpl);
  if (config.smtp) {
    const { host, port, user, pass, from } = config.smtp;
    const transport = nodemailer.createTransport({
      host, port, secure: port === 465, auth: user ? { user, pass } : undefined,
      connectionTimeout: limits.connectionMs, greetingTimeout: limits.greetingMs, socketTimeout: limits.socketMs,
    });
    return {
      enabled: true,
      kind: 'smtp',
      async send(message) {
        let timer: NodeJS.Timeout | undefined;
        const overdue = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`The mail server did not finish the send within ${Math.round(limits.sendMs / 1000)} seconds`)), limits.sendMs);
        });
        try {
          await Promise.race([transport.sendMail({ from, to: message.to, subject: message.subject, text: message.text, html: message.html }), overdue]);
        } finally {
          clearTimeout(timer);
        }
      },
    };
  }
  if (devOutboxAllowed(config)) return createDevOutbox(print);
  return { enabled: false, kind: 'none', async send() {} };
}

// For tests: records what would have been sent. `fail` makes every send throw.
export function createFakeMailer(enabled = true): Mailer & { sent: MailMessage[]; fail: boolean } {
  const sent: MailMessage[] = [];
  const mailer = {
    enabled, sent, fail: false, kind: (enabled ? 'smtp' : 'none') as Mailer['kind'],
    async send(message: MailMessage) {
      if (!enabled) return;
      if (mailer.fail) throw new Error('mail failed');
      sent.push(message);
    },
  };
  return mailer;
}
