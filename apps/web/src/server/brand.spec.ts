import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { brandInfo, readBrandInfo } from './brand.js';
import { createTestApp, testConfig, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(async () => { await t.close(); });

describe('the brand pack in the web app', () => {
  it('GET /api/app answers without a session with the app name and the configured pack\'s name, website, and time zone, and no logo', async () => {
    const res = await t.app.request('/api/app');
    expect(res.status).toBe(200);
    const body = await res.json() as { appName: string; brand: { name: string; website: string; timezone: string; logo: string | null } };
    const b = brandInfo();
    expect(body.appName).toBe('Qerr');
    // the logo is a company's, served to its members only; signed out there is none
    expect(body.brand).toEqual({ name: b.name, website: b.website, timezone: b.timezone, logo: null });
    expect(JSON.stringify(body)).not.toMatch(/logos\/|brands\/|#[0-9A-Fa-f]{6}/);
  });

  it('serves the brand\'s logo mark as a PNG to a member of the active company, and to no one signed out', async () => {
    expect((await t.app.request('/brand/logo-mark.png')).status).toBe(401);
    const cookie = await t.signIn(await t.createUser('editor'));
    expect((await t.api(cookie).get('/api/app')).body.brand.logo).toMatch(/^\/brand\/logo-mark\.png\?v=/);
    const res = await t.app.request('/brand/logo-mark.png', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  });

  it('/api/app fails plainly when the membership cannot be read, instead of passing off the pack\'s brand', async () => {
    const cookie = await t.signIn(await t.createUser('editor'));
    const spy = vi.spyOn(t.prisma.membership, 'findUnique').mockRejectedValue(new Error('database down'));
    const quiet = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect((await t.api(cookie).get('/api/app')).status).toBe(500);
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
  });

  it('APP_NAME and MAIL_FROM_NAME override the names taken from the brand', () => {
    expect(testConfig().appName).toBe('Qerr');
    expect(testConfig().mailFromName).toBe(brandInfo().name);
    const named = testConfig({ APP_NAME: 'Studio hub', MAIL_FROM_NAME: 'Studio' });
    expect(named.appName).toBe('Studio hub');
    expect(named.mailFromName).toBe('Studio');
  });

  it('reads a brand file: an unknown time zone falls back to UTC, a logo outside the repository is ignored', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-brand-'));
    try {
      const file = path.join(dir, 'brand.json');
      fs.writeFileSync(file, JSON.stringify({ name: 'Studio', website: 'studio.example', tagline: 'Hello.', timezone: 'Mars/Base', series: { b: { name: 'Bee' }, a: {} }, logos: { mark: '/etc/passwd.png' } }));
      expect(readBrandInfo(file)).toEqual({ name: 'Studio', website: 'studio.example', tagline: 'Hello.', timezone: 'UTC', country: null, logoMarkFile: null, money: null });
      fs.writeFileSync(file, '{nope');
      expect(() => readBrandInfo(file)).toThrow(/could not be read .*Set BRAND_DIR/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
