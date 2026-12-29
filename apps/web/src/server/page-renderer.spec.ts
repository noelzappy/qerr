// The renderer (renderer/server.ts) and the app's client of it (services/page-renderer.ts): a page goes there and back, a bad message never
// stops it, and without it the app says so instead of running the page itself.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { engineImport } from './engine/root.js';
import { MAX_MESSAGE_BYTES, readMessage, writeMessage, type AiPageInput, type AiPageResult } from './renderer/protocol.js';
import { serveRenderer } from './renderer/server.js';
import { threeSource } from './renderer/three.js';
import { assertPageRenderer, createPageRenderer, RendererUnavailable } from './services/page-renderer.js';

const PAGE: AiPageInput = {
  html: '<p>Hi</p>', fontCss: '', logo: { src: 'data:image/png;base64,AA', width: 10, height: 5, wordmarkFrom: 2 }, pictures: { picture: 'data:image/png;base64,AA' },
  words: { must: ['Hi'], may: [] }, targets: { large: 4.5, body: 4.5 },
};
let dir: string, socketPath: string, server: net.Server | null = null;
const start = async (draw: (i: AiPageInput) => Promise<AiPageResult>) => { server = await serveRenderer(socketPath, draw); };
const drawPage = (over = {}, wait?: number) => createPageRenderer({ rendererSocket: socketPath, isProduction: true, ...over }, wait);
const raw = (send: (s: net.Socket) => void) => new Promise<unknown>((resolve, reject) => { const s = net.connect(socketPath, () => send(s)); readMessage(s).then(resolve, reject); });

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-renderer-')); socketPath = path.join(dir, 'r.sock'); });
afterEach(async () => { await new Promise<void>((r) => (server ? server.close(() => r()) : r())); server = null; fs.rmSync(dir, { recursive: true, force: true }); });

describe('the renderer', () => {
  it('takes a page and answers with its picture and its problems, one page at a time', async () => {
    let busy = 0, most = 0;
    await start(async (i) => { most = Math.max(most, ++busy); await new Promise((r) => setTimeout(r, 20)); busy--; return { ok: i.html !== 'bad', jpeg: Buffer.from(i.html), problems: i.html === 'bad' ? ['no'] : [] }; });
    const [a, b] = await Promise.all([drawPage()(PAGE), drawPage()({ ...PAGE, html: 'bad' })]);
    expect([a.ok, a.jpeg!.toString(), a.problems]).toEqual([true, '<p>Hi</p>', []]);
    expect([b.ok, b.problems]).toEqual([false, ['no']]);
    expect(most).toBe(1);
  });

  it('refuses a message that is too long, is not JSON or is not a page, and lives on', async () => {
    await start(async () => ({ ok: true, jpeg: null, problems: [] }));
    const head = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
    expect(await raw((s) => s.write(head(MAX_MESSAGE_BYTES + 1)))).toEqual({ error: expect.stringMatching(/at most/) });
    expect(await raw((s) => { s.write(head(3)); s.write('{x}'); })).toEqual({ error: 'the message is not JSON' });
    expect(await raw((s) => writeMessage(s, { ...PAGE, pictures: { picture: 'https://pictures.example/a.png' } }))).toEqual({ error: 'the message is not a page' });
    expect((await drawPage()(PAGE)).ok).toBe(true);
  });

  it('answers for a page that makes the engine throw, and draws the next one', async () => {
    let n = 0;
    await start(async () => { if (!n++) throw new Error('no Chrome'); return { ok: true, jpeg: null, problems: [] }; });
    await expect(drawPage()(PAGE)).rejects.toThrow(/not available \(the renderer failed: no Chrome\)/);
    expect((await drawPage()(PAGE)).ok).toBe(true);
  });

  it('that is not there, not set, or busy is said, never replaced by a Chrome in the app', async () => {
    await expect(drawPage()(PAGE)).rejects.toBeInstanceOf(RendererUnavailable);
    await expect(drawPage({ rendererSocket: undefined })(PAGE)).rejects.toThrow(/RENDERER_SOCKET is not set/);
    await expect(assertPageRenderer({ rendererSocket: socketPath, isProduction: true })).rejects.toBeInstanceOf(RendererUnavailable);
    await expect(assertPageRenderer({ isProduction: true })).rejects.toBeInstanceOf(RendererUnavailable);
    await start(() => new Promise(() => {}));
    await assertPageRenderer({ rendererSocket: socketPath, isProduction: true });
    await expect(drawPage({}, 50)(PAGE)).rejects.toThrow(/it is busy/);
  });

  it('that goes away while it draws counts against the page', async () => {
    server = net.createServer((s) => { s.once('data', () => s.destroy()); }).listen(socketPath);
    await new Promise((r) => server!.once('listening', r));
    const r = await drawPage()(PAGE);
    expect(r).toEqual({ ok: false, jpeg: null, problems: ['the page stopped the renderer: make it simpler'] });
  });

  it('is named by an absolute path', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', APP_URL: 'https://qerr.example.com', BETTER_AUTH_SECRET: 'x'.repeat(40), APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') };
    expect(loadConfig({ ...base, RENDERER_SOCKET: '/run/qerr/renderer.sock' }).rendererSocket).toBe('/run/qerr/renderer.sock');
    expect(() => loadConfig({ ...base, RENDERER_SOCKET: 'renderer.sock' })).toThrow(/RENDERER_SOCKET must be an absolute path/);
  });
});

describe('Three.js for a page', () => {
  it('is one script that defines THREE, sent only with a page that names it', async () => {
    const box: Record<string, any> = { console, self: {}, performance };
    vm.runInNewContext(`${threeSource()};this.T = THREE;`, box);
    expect([typeof box.T.WebGLRenderer, typeof box.T.Vector3, box.T.REVISION]).toEqual(['function', 'function', '188']);
    const got: (string | undefined)[] = [];
    await start(async (i) => { got.push(i.three); return { ok: true, jpeg: null, problems: [] }; });
    await drawPage()(PAGE);
    await drawPage()({ ...PAGE, html: '<script>new THREE.Scene()</script>' });
    expect([got[0], got[1]?.slice(0, 11)]).toEqual([undefined, 'var THREE =']);
  });

  it('draws in a real page', async () => {
    const chrome = await engineImport<{ findChrome(): string | null }>('design/chrome');
    if (!chrome.findChrome()) return;
    const { loadBrand } = await engineImport<{ loadBrand(o: { dir: string }): unknown }>('design/brand');
    const { aiPageKit } = await engineImport<{ aiPageKit(b: unknown, w: string): { fontCss: string; logo: AiPageInput['logo'] } }>('design/ai-page');
    const kit = aiPageKit(loadBrand({ dir: 'brands/demo' }), 'Save together');
    const html = `<div style="position:absolute;inset:0;background:#14213D;color:#fff;font:700 150px/1 Archivo"><canvas id="c" width="1080" height="600" style="position:absolute;top:500px;left:0"></canvas><p style="margin:64px">Save together</p><div style="position:absolute;left:64px;bottom:64px;width:260px">{{logo:white}}</div></div>
<script>const r=new THREE.WebGLRenderer({canvas:document.getElementById('c'),antialias:true}),s=new THREE.Scene(),k=new THREE.PerspectiveCamera(50,1.8,.1,50);k.position.z=5;s.add(new THREE.Mesh(new THREE.BoxGeometry(2,2,2),new THREE.MeshStandardMaterial({color:0xffa50a})),new THREE.DirectionalLight(0xffffff,3));r.render(s,k)</script>`;
    const r = await createPageRenderer({ isProduction: false })({ ...PAGE, html, pictures: {}, fontCss: kit.fontCss, logo: kit.logo, words: { must: ['Save together'], may: [] } });
    expect(r.problems).toEqual([]);
  });
});
