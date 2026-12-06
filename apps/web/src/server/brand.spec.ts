import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readBrandInfo } from './brand.js';
import { createTestApp, testConfig, type TestApp } from './testing.js';

let t: TestApp;
beforeAll(async () => { t = await createTestApp(); });
afterAll(async () => { await t.close(); });

describe('the brand pack in the web app', () => {
  it('GET /api/app answers without a session with the app name only: no company brand, no logo', async () => {
    const res = await t.app.request('/api/app');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ appName: 'Qerr' });
  });

  it('serves the active company\'s logo mark as a PNG to its member, and nothing signed out', async () => {
    expect((await t.app.request('/api/brand/logo-mark.png')).status).toBe(401);
    expect((await t.app.request('/api/brand')).status).toBe(401);
    const cookie = await t.signIn(await t.createUser('editor'));
    expect((await t.api(cookie).get('/api/brand')).body.logo).toMatch(/^\/api\/brand\/logo-mark\.png\?v=/);
    const res = await t.app.request('/api/brand/logo-mark.png', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  });

  it('the mail sender is the app by default; QERR_APP_NAME and MAIL_FROM_NAME override the names', () => {
    expect(testConfig().appName).toBe('Qerr');
    expect(testConfig().mailFromName).toBe('Qerr');
    expect(testConfig({ QERR_APP_NAME: 'Studio hub' }).mailFromName).toBe('Studio hub');
    const named = testConfig({ QERR_APP_NAME: 'Studio hub', MAIL_FROM_NAME: 'Studio' });
    expect(named.appName).toBe('Studio hub');
    expect(named.mailFromName).toBe('Studio');
  });

  it('ignores the APP_NAME a host sets: a hosting panel name never reaches the pages or the mail', () => {
    const hosted = testConfig({ APP_NAME: 'qerr-cc-abcdef' });
    expect(hosted.appName).toBe('Qerr');
    expect(hosted.mailFromName).toBe('Qerr');
  });

  it('reads a brand file: an unknown time zone falls back to UTC, a logo outside the repository is ignored', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-brand-'));
    try {
      const file = path.join(dir, 'brand.json');
      fs.writeFileSync(file, JSON.stringify({ name: 'Studio', website: 'studio.example', tagline: 'Hello.', timezone: 'Mars/Base', series: { b: { name: 'Bee' }, a: {} }, logos: { mark: '/etc/passwd.png' } }));
      expect(readBrandInfo(file)).toEqual({ name: 'Studio', website: 'studio.example', tagline: 'Hello.', timezone: 'UTC', country: null, logoMarkFile: null, money: null });
      fs.writeFileSync(file, '{nope');
      expect(() => readBrandInfo(file)).toThrow(/could not be read/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
