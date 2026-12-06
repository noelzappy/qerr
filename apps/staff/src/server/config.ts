// The staff app's environment, parsed once. Failing here is deliberate: a half-configured server must not start.
// The staff app has its own origin (STAFF_URL) and its own session secret (STAFF_AUTH_SECRET). It refuses to start when that
// secret is the company app's (BETTER_AUTH_SECRET, read only for this comparison) or when STAFF_URL is the company app's origin.
import { z } from 'zod';
import { createKeyring, parseOldKeys, type Keyring } from './crypto.js';
import { storageSecrets } from './storage/secrets.js';

const optional = z.string().trim().optional().transform((v) => (v ? v : undefined));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  STAFF_URL: z.string().url('STAFF_URL must be a full URL such as https://staff.qerr.example.com'),
  STAFF_AUTH_SECRET: z.string().min(32, 'STAFF_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_SECRET: z.string({ message: 'BETTER_AUTH_SECRET is required (the company app\'s secret, to check the staff secret differs)' })
    .min(1, 'BETTER_AUTH_SECRET is required (the company app\'s secret, to check the staff secret differs)'),
  // The company app's address. When given, STAFF_URL must be another origin.
  APP_URL: optional,
  // How many proxies in front of the app append to X-Forwarded-For (Traefik on Dokploy: 1).
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  // 'on' | 'off'. Default: on in production, off elsewhere.
  RATE_LIMIT: z.enum(['on', 'off']).optional(),
  // Mail, read the same way as the company app's (apps/web/src/server/config.ts): approve and decline email the owners.
  // ZeptoMail is the primary transport; SMTP is the alternative; with neither, nothing is emailed and the page says so.
  QERR_APP_NAME: optional,
  ZEPTOMAIL_API_KEY: optional,
  MAIL_FROM: optional,
  MAIL_FROM_NAME: optional,
  SMTP_HOST: optional,
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: optional,
  SMTP_PASS: optional,
  // The company app's encryption key, the same value (and version, and old keys) as there: the storage key id and secret a staff
  // member saves in the Storage page are stored encrypted with it, and both apps read them back.
  APP_ENCRYPTION_KEY: z.string({ message: 'APP_ENCRYPTION_KEY is required (the company app\'s key: base64 of 32 random bytes)' })
    .min(1, 'APP_ENCRYPTION_KEY is required (the company app\'s key: base64 of 32 random bytes)'),
  APP_ENCRYPTION_KEY_VERSION: z.coerce.number().int().min(1).default(1),
  APP_ENCRYPTION_KEY_OLD: optional,
  // The Chrome the preview renderer starts; the engine finds one itself when this is not set.
  CHROME_PATH: optional,
});

export interface StaffConfig {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  databaseUrl: string;
  staffUrl: string;
  staffOrigin: string;
  // Only the staff origin: no extra origins, never the company app's.
  trustedOrigins: string[];
  trustedProxyHops: number;
  rateLimitEnabled: boolean;
  authSecret: string;
  // The company app's address (APP_URL), for the link in the approval email; null when not given.
  appUrl: string | null;
  appName: string;
  zepto: { apiKey: string; from: string; fromName: string } | null;
  smtp: { host: string; port: number; user?: string; pass?: string; from: string } | null;
  // APP_ENCRYPTION_KEY (current and old): encrypts and decrypts the storage keys saved in the Storage page.
  keyring: Keyring;
  // APP_ENCRYPTION_KEY and each key of APP_ENCRYPTION_KEY_OLD exactly as written, for the log to mask; never used to encrypt.
  encryptionKeyTexts: string[];
  chromePath?: string;
}

/** Every secret value in the config, and the storage key id and secret saved in the Storage page (storage/secrets.ts, once
 * decrypted), for the log to mask (describeError's `secrets`): never written out, only compared. */
export function logSecretsOf(config: StaffConfig): string[] {
  const keys = [...(config.keyring?.keys.values() ?? [])].flatMap((k) => [k.toString('base64'), k.toString('base64').replace(/=+$/, ''), k.toString('base64url'), k.toString('hex')]);
  const written = (config.encryptionKeyTexts ?? []).flatMap((t) => [t, t.trim(), t.trim().replace(/=+$/, '')]);
  return [config.authSecret, config.zepto?.apiKey, config.smtp?.pass, ...storageSecrets(), ...keys, ...written]
    .filter((s): s is string => typeof s === 'string' && s.length >= 6);
}

const unusable = (lines: string[]) => new Error(`The environment is not usable:\n  - ${lines.join('\n  - ')}`);

export function loadConfig(env: Record<string, string | undefined> = process.env): StaffConfig {
  const parsed = schema.safeParse(env);
  // Names and messages only; never the values.
  if (!parsed.success) throw unusable(parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`));
  const e = parsed.data;
  if (e.STAFF_AUTH_SECRET === e.BETTER_AUTH_SECRET) {
    throw unusable(['STAFF_AUTH_SECRET must differ from BETTER_AUTH_SECRET: the staff app signs its sessions with a secret of its own']);
  }
  if (e.ZEPTOMAIL_API_KEY && !e.MAIL_FROM) throw unusable(['MAIL_FROM: required when ZEPTOMAIL_API_KEY is set (for example noreply@example.com)']);
  // The approval email links to the company app, so a deployment that sends mail must say where that is.
  if ((e.ZEPTOMAIL_API_KEY || e.SMTP_HOST) && !e.APP_URL) throw unusable(['APP_URL: required when mail is configured (the approval email links to the company app)']);
  const staffUrl = e.STAFF_URL.replace(/\/+$/, '');
  const staffOrigin = new URL(staffUrl).origin;
  if (e.APP_URL) {
    let appOrigin: string;
    try {
      appOrigin = new URL(e.APP_URL).origin;
    } catch {
      throw unusable(['APP_URL must be a full URL such as https://qerr.example.com']);
    }
    if (appOrigin === staffOrigin) throw unusable(['STAFF_URL must be another origin than APP_URL: the staff app is served on an address of its own']);
  }
  let keyring: Keyring;
  try {
    keyring = createKeyring({ version: e.APP_ENCRYPTION_KEY_VERSION, key: e.APP_ENCRYPTION_KEY }, parseOldKeys(e.APP_ENCRYPTION_KEY_OLD));
  } catch (err) {
    throw unusable([`APP_ENCRYPTION_KEY: ${(err as Error).message}`]);
  }
  const appName = e.QERR_APP_NAME ?? 'Qerr';
  const mailFrom = e.MAIL_FROM ?? 'no-reply@localhost';
  const mailFromName = e.MAIL_FROM_NAME ?? appName;
  return {
    nodeEnv: e.NODE_ENV,
    isProduction: e.NODE_ENV === 'production',
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    staffUrl,
    staffOrigin,
    trustedOrigins: [staffOrigin],
    trustedProxyHops: e.TRUSTED_PROXY_HOPS,
    rateLimitEnabled: (e.RATE_LIMIT ?? (e.NODE_ENV === 'production' ? 'on' : 'off')) === 'on',
    authSecret: e.STAFF_AUTH_SECRET,
    appUrl: e.APP_URL ? e.APP_URL.replace(/\/+$/, '') : null,
    appName,
    zepto: e.ZEPTOMAIL_API_KEY ? { apiKey: e.ZEPTOMAIL_API_KEY.trim().replace(/^Zoho-enczapikey\s+/i, ''), from: mailFrom, fromName: mailFromName } : null,
    keyring,
    encryptionKeyTexts: [e.APP_ENCRYPTION_KEY, ...parseOldKeys(e.APP_ENCRYPTION_KEY_OLD).map((k) => k.key)],
    chromePath: e.CHROME_PATH,
    smtp: e.SMTP_HOST ? { host: e.SMTP_HOST, port: e.SMTP_PORT, user: e.SMTP_USER, pass: e.SMTP_PASS, from: mailFrom } : null,
  };
}
