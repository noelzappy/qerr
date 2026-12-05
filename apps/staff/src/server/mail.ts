// Email for the staff app: the approved and declined messages approve and decline send to every owner of the company.
// Copied from apps/web/src/server/mail.ts (the staff app imports nothing from apps/web): the transports, the escaping helpers and the
// two templates are the same text. Keep the two in step.
import nodemailer from 'nodemailer';
import type { StaffConfig } from './config.js';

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
  kind: 'zeptomail' | 'smtp' | 'none';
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

// The plain-text and HTML forms of a short message without a link. Every value is escaped for HTML.
export function textEmail(parts: { greeting?: string; paragraphs: string[] }): { text: string; html: string } {
  const all = [parts.greeting, ...parts.paragraphs].filter((x): x is string => Boolean(x));
  const html = `<!doctype html><html lang="en-GB"><body style="font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;line-height:1.5">${all.map((s) => `<p style="margin:0 0 16px">${escapeHtml(s)}</p>`).join('')}</body></html>`;
  return { text: all.join('\n\n'), html };
}

// The waitlist decisions. Each returns a message for mailer.send().
type Composed = Pick<MailMessage, 'subject' | 'text' | 'html'>;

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

function createZeptoMailer(zepto: NonNullable<StaffConfig['zepto']>, fetchImpl: typeof fetch): Mailer {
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

export function createMailer(config: Pick<StaffConfig, 'zepto' | 'smtp'>, fetchImpl: typeof fetch = fetch, limits: typeof SMTP_LIMITS = SMTP_LIMITS): Mailer {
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
