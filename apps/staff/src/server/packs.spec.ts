// Publishing template packs from the staff app: only staff reach the routes; an upload validates the pack, records a run and answers 202 at
// once, and the run (a check, or a publish) goes on in the background one at a time, with its progress, problems, sample pictures and result
// read from GET /api/packs/runs/:id. A check stores nothing; a publish writes the files under packs/<packId>/<version>/ first and the rows
// last, audited with the staff id; the same document twice is a conflict, and so is losing the race for a version number or a slug (a new
// pack's files are then deleted); a composition that fails the gate stops the publish; the starter pack's slug is reserved; a repeat
// upload joins the run going; a run over its time cap fails and cleans up; runs a stopped process left behind are failed at start; staff
// list and hide a pack. The gate (render.ts gatePack, real Chrome) is replaced by a stand-in here: render.spec.ts draws a real pack.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, testDatabaseUrl, type TestApp } from '../../../web/src/server/testing.js';
import type { CompositionGate, GateRequest } from './render.js';
import { createPackPublisher, failInterruptedRuns, packKey, RESTARTED, SHUTDOWN_MS, SHUTTING_DOWN, STOPPING } from './services/pack-publish.js';
import { createStaffTestApp, STAFF_TEST_ORIGIN } from './testing.js';

type Json = Record<string, any>; // any: pack documents are data the tests write hostile and odd values into

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
// The smallest bytes a JPEG sniff accepts: the stand-in gate's "sample picture".
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);

let web: TestApp;
let s: Awaited<ReturnType<typeof createStaffTestApp>>;
let staffId: string;
let cookies: string;
let PNG: Buffer;
let shippedPack: () => Json;
// What the stand-in gate was asked, and which compositions it fails ("<lookId>/<kind>/<index>").
const gateCalls: GateRequest[] = [];
let failing = new Set<string>();
// When set, the stand-in gate waits for it before answering, and marks its answer incomplete (so it is not cached).
let hold: Promise<void> | null = null;
// When set, the stand-in gate waits for it as each look starts (after telling onLook), so a test can read the progress.
let atLook: ((lookAt: number) => Promise<void>) | null = null;

// Rejects with the signal's reason when the run is stopped, as the real gate does (it closes its Chrome).
const unlessStopped = <T>(p: Promise<T>, signal?: AbortSignal) => new Promise<T>((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  p.then(resolve, reject);
});

async function standInGate(req: GateRequest): Promise<CompositionGate[]> {
  gateCalls.push(req);
  const incomplete = hold !== null;
  if (hold) await unlessStopped(hold, req.signal);
  const out: CompositionGate[] = [];
  for (const [lookAt, look] of req.looks.entries()) {
    req.onLook?.(lookAt, req.looks.length, String(look.name ?? look.id));
    if (atLook) await unlessStopped(atLook(lookAt), req.signal);
    const seen: Record<string, number> = {};
    for (const c of look.compositions as Json[]) {
      const index = (seen[c.kind] = (seen[c.kind] ?? -1) + 1);
      const bad = failing.has(`${look.id}/${c.kind}/${index}`);
      out.push({
        lookId: String(look.id), kind: c.kind, index, name: c.name ?? c.kind, passed: !bad,
        checks: [{ name: 'render:sample', passed: true }, { name: 'render:stress', passed: !bad, ...(bad ? { message: 'Stress copy: The text does not fit' } : {}) }],
        preview: Buffer.concat([JPEG, Buffer.from(`${look.id}/${c.kind}/${index}`)]),
        ...(incomplete ? { incomplete: true } : {}),
      });
    }
  }
  return out;
}

beforeAll(async () => {
  web = await createTestApp();
  s = await createStaffTestApp({ databaseUrl: testDatabaseUrl(), packGate: standInGate });
  const png = await import(pathToFileURL(path.join(ROOT, 'packages/engine/testlib/png.ts')).href);
  // A 2x2 transparent picture drawn in code.
  PNG = png.pngBytes(2, 2, (x: number, y: number) => [200, 40 * x, 40 * y, x === y ? 0 : 255], { alpha: true });
  shippedPack = (await import('@qerr/engine/design/pack' as string)).shippedPack;
});
beforeEach(async () => {
  await web.reset();
  s.reset();
  gateCalls.length = 0;
  failing = new Set();
  hold = null;
  atLook = null;
  const staff = await s.createStaff({ name: 'Ops' });
  staffId = staff.id;
  cookies = await s.signIn(staff);
});
afterAll(async () => {
  await s?.close();
  await web?.close();
});

// A pack of two of the engine's looks (as copies) and one transparent picture.
function pack(extra: Json = {}): Json {
  const base = shippedPack();
  return {
    ...base,
    slug: 'autumn-market', name: 'Autumn market', description: 'Warm looks for the season.',
    looks: base.looks.filter((l: Json) => l.id === 'clean' || l.id === 'retail'),
    files: [{ sha256: sha(PNG), kind: 'picture', name: 'leaf.png', mediaType: 'image/png', licence: 'own-drawn', source: 'Drawn in code for the test', credit: '', data: PNG.toString('base64') }],
    ...extra,
  };
}
// The signed-in staff member, as a publisher of its own is given it.
const me = () => ({ id: staffId, email: 'ops@qerr.test', name: 'Ops', role: 'admin' as const });
const compositions = (doc: Json) => doc.looks.reduce((n: number, l: Json) => n + l.compositions.length, 0);

// `who`: the Cookie header, or null for none.
async function send(url: string, doc: unknown, fields: Record<string, string> = {}, who: string | null = cookies, fileName = 'pack.json') {
  const form = new FormData();
  form.set('file', new File([typeof doc === 'string' ? doc : JSON.stringify(doc)], fileName, { type: 'application/json' }));
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const headers: Record<string, string> = { origin: STAFF_TEST_ORIGIN };
  if (who) headers.cookie = who;
  const res = await s.app.request(url, { method: 'POST', headers, body: form });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, body, headers: res.headers };
}
const waitUntil = async (what: string, ok: () => Promise<boolean>, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) if (await ok()) return;
  throw new Error(`Timed out waiting until ${what}`);
};
// A run as GET /api/packs/runs/:id answers it, once it is done or failed.
async function finished(runId: string, app = s, who = cookies): Promise<any> {
  let run: Json = {};
  await waitUntil(`run ${runId} ends`, async () => {
    run = (await app.api(who).get(`/api/packs/runs/${runId}`)).body;
    return run.status === 'done' || run.status === 'failed';
  });
  return run;
}
// POST, then (for a 202) the run it started, followed to its end: { status, body } where body is the finished run (or the refusal).
async function started(url: string, doc: unknown, fields: Record<string, string>): Promise<{ status: number; body: any; accepted: any }> {
  const res = await send(url, doc, fields, cookies);
  if (res.status !== 202) return { status: res.status, body: res.body, accepted: null };
  return { status: res.status, accepted: res.body, body: await finished(res.body.runId) };
}
const upload = (doc: unknown) => started('/api/packs/upload', doc, {});
const publish = (doc: unknown) => started('/api/packs/publish', doc, { confirm: 'true' });
const stored = () => [...s.storage.objects.keys()].sort();
const rows = async () => ({ packs: await s.prisma.pack.count(), versions: await s.prisma.packVersion.count(), files: await s.prisma.packFile.count() });

describe('who reaches the pack routes', () => {
  it('a company user’s session, or none, gets 401 on every pack route', async () => {
    const owner = await web.createUser('owner');
    const company = await web.signIn(owner);
    const run = await s.prisma.packPublishRun.create({ data: { kind: 'check', slug: 'autumn-market', hash: 'a'.repeat(64), staffId } });
    for (const who of [company, null]) {
      expect((await s.api(who ?? undefined).get('/api/packs')).status).toBe(401);
      expect((await send('/api/packs/upload', pack(), {}, who)).status).toBe(401);
      expect((await send('/api/packs/publish', pack(), { confirm: 'true' }, who)).status).toBe(401);
      expect((await s.api(who ?? undefined).get(`/api/packs/runs/${run.id}`)).status).toBe(401);
      expect((await s.api(who ?? undefined).post('/api/packs/autumn-market/status', { status: 'listed' })).status).toBe(401);
      expect((await s.api(who ?? undefined).get('/api/packs/autumn-market/versions/1/previews/0')).status).toBe(401);
    }
    expect(gateCalls).toHaveLength(0);
    expect(stored()).toEqual([]);
  });
});

describe('POST /api/packs/upload', () => {
  it('answers 202 with a run at once, and the run ends with no problems and a sample picture of every composition, storing nothing', async () => {
    const doc = pack();
    const res = await upload(doc);
    expect(res.status).toBe(202);
    expect(res.accepted).toEqual({ runId: expect.any(String), status: 'queued', joined: false });
    expect(res.body).toMatchObject({ id: res.accepted.runId, kind: 'check', status: 'done', slug: 'autumn-market', problems: [], error: null, result: null });
    expect(res.body.progress).toEqual({ looksDone: 2, looksTotal: 2, currentLook: null });
    expect(res.body.previews).toHaveLength(compositions(doc));
    expect(res.body.previews[0]).toMatchObject({ lookId: doc.looks[0].id, passed: true });
    expect(res.body.previews[0].image).toMatch(/^data:image\/jpeg;base64,/);
    // the pack's files reach the gate with their bytes (the renderer copies them into its run and names them on the demo brand)
    expect(gateCalls[0]!.files).toEqual([expect.objectContaining({ sha256: sha(PNG), kind: 'picture', mediaType: 'image/png' })]);
    expect(Buffer.compare(gateCalls[0]!.files[0]!.bytes, PNG)).toBe(0);
    expect(stored()).toEqual([]);
    expect(await rows()).toEqual({ packs: 0, versions: 0, files: 0 });
  });

  it('answers before the check has drawn anything, and the run shows its progress look by look', async () => {
    const gates: Array<() => void> = [];
    atLook = () => new Promise<void>((r) => { gates.push(r); });
    const doc = pack();
    const res = await send('/api/packs/upload', doc, {});
    expect(res.status).toBe(202);
    const id = res.body.runId;
    const progress = async () => (await s.api(cookies).get(`/api/packs/runs/${id}`)).body;
    await waitUntil('the first look starts', async () => (await progress()).progress.currentLook === doc.looks[0].name);
    expect(await progress()).toMatchObject({ status: 'running', progress: { looksDone: 0, looksTotal: 2, currentLook: doc.looks[0].name }, previews: [] });
    gates.shift()!();
    await waitUntil('the second look starts', async () => (await progress()).progress.currentLook === doc.looks[1].name);
    expect((await progress()).progress).toEqual({ looksDone: 1, looksTotal: 2, currentLook: doc.looks[1].name });
    gates.shift()!();
    expect(await finished(id)).toMatchObject({ status: 'done', progress: { looksDone: 2, looksTotal: 2 }, problems: [] });
  });

  it('answers an invalid pack with 422 and its problems, starts no run, draws nothing and writes nothing', async () => {
    const res = await upload(pack({ name: 'Hi <b>there</b>', colours: { ink: '#000000' }, files: [{ ...pack().files[0], sha256: '0'.repeat(64) }] }));
    expect(res.status).toBe(422);
    expect(res.body.problems.some((p: string) => p.startsWith('name:'))).toBe(true);
    expect(res.body.problems.some((p: string) => p.startsWith('colours:'))).toBe(true);
    expect(res.body.problems.some((p: string) => p.startsWith('files[0].sha256:'))).toBe(true);
    expect(gateCalls).toHaveLength(0);
    expect(await s.prisma.packPublishRun.count()).toBe(0);
    expect(stored()).toEqual([]);
    expect(await rows()).toEqual({ packs: 0, versions: 0, files: 0 });
  });

  it('checks the rules with the AI library (validatePackWithRules)', async () => {
    const doc = pack();
    const res = await upload({ ...doc, rules: { clean: { 'statement/0': { maxUses: -3 } } } });
    expect(res.status).toBe(422);
    expect(res.body.problems.some((p: string) => p.startsWith('rules["clean"]["statement/0"]'))).toBe(true);
  });

  it('refuses what is not one JSON file', async () => {
    expect((await send('/api/packs/upload', '{not json', {})).status).toBe(400);
    expect((await send('/api/packs/upload', pack(), {}, cookies, 'pack.zip')).status).toBe(400);
    const res = await s.app.request('/api/packs/upload', { method: 'POST', headers: { origin: STAFF_TEST_ORIGIN, cookie: cookies, 'content-type': 'application/json' }, body: JSON.stringify(pack()) });
    expect(res.status).toBe(400);
  });

  it('refuses the reserved slugs: the seeded starter pack and the company app\'s imports route', async () => {
    for (const slug of ['qerr-starter', 'imports']) {
      const res = await upload(pack({ slug }));
      expect(res.status).toBe(422);
      expect(res.body.problems).toEqual([expect.stringMatching(new RegExp(`^slug: "${slug}" is reserved`))]);
      expect((await publish(pack({ slug }))).status).toBe(422);
    }
    expect(gateCalls).toHaveLength(0);
    expect(await rows()).toEqual({ packs: 0, versions: 0, files: 0 });
  });

  it('joins the run already going for the same document instead of drawing it twice, and answers a kept check at once', async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => { release = r; });
    const a = await send('/api/packs/upload', pack(), {});
    const b = await send('/api/packs/upload', pack(), {});
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(b.body).toMatchObject({ runId: a.body.runId, joined: true });
    release();
    const run = await finished(a.body.runId);
    expect(run.status).toBe('done');
    expect(gateCalls).toHaveLength(1);
    expect(await s.prisma.packPublishRun.count()).toBe(1);
    // the run marked itself incomplete, so it was not kept: the next upload draws again
    hold = null;
    const again = await upload(pack());
    expect(again.accepted.runId).not.toBe(a.body.runId);
    expect(gateCalls).toHaveLength(2);
    // that answer is kept: the same document once more is a run that is done at once, with the sample pictures, and draws nothing
    const kept = await send('/api/packs/upload', pack(), {});
    expect(kept.body).toMatchObject({ status: 'done', joined: false });
    const keptRun = (await s.api(cookies).get(`/api/packs/runs/${kept.body.runId}`)).body;
    expect(keptRun).toMatchObject({ status: 'done', problems: [] });
    expect(keptRun.previews).toHaveLength(compositions(pack()));
    expect(gateCalls).toHaveLength(2);
  });

  it('makes one run of two identical uploads sent at the same moment', async () => {
    const [a, b] = await Promise.all([send('/api/packs/upload', pack(), {}), send('/api/packs/upload', pack(), {})]);
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(b.body.runId).toBe(a.body.runId);
    expect([a.body.joined, b.body.joined].sort()).toEqual([false, true]);
    await finished(a.body.runId);
    expect(await s.prisma.packPublishRun.count()).toBe(1);
    expect(gateCalls).toHaveLength(1);
  });

  it('answers 404 for a run that does not exist or an id that is not one', async () => {
    expect((await s.api(cookies).get('/api/packs/runs/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await s.api(cookies).get('/api/packs/runs/not-a-run')).status).toBe(404);
  });
});

// A look that places the pack's own picture (`pack:<sha256>`): validateLook holds it to the pack's files (the engine's pack: refs), so it
// passes, the gate receives the picture (render.spec.ts draws such a pack in real Chrome) and it publishes like any other pack.
function packWithPicture(): Json {
  const doc = pack();
  const look = structuredClone(doc.looks.find((l: Json) => l.id === 'clean'));
  look.compositions = look.compositions.filter((c: Json) => c.kind === 'statement').slice(0, 1);
  look.compositions[0].elements.push({ type: 'graphic', ref: `pack:${sha(PNG)}`, at: 'bottom-right', size: 's', z: 2 });
  return { ...doc, looks: [look] };
}

describe('a look that places a pack picture', () => {
  it('passes the checks, reaches the gate with the picture and publishes', async () => {
    const res = await upload(packWithPicture());
    expect(res.body).toMatchObject({ status: 'done', problems: [] });
    expect(gateCalls).toHaveLength(1);
    expect((gateCalls[0]!.looks[0] as Json).compositions[0].elements.some((e: Json) => e.ref === `pack:${sha(PNG)}`)).toBe(true);
    expect(gateCalls[0]!.files).toEqual([expect.objectContaining({ sha256: sha(PNG), kind: 'picture', mediaType: 'image/png' })]);
    const pub = await publish(packWithPicture());
    expect(pub.body.status, JSON.stringify(pub.body)).toBe('done');
    const p = await s.prisma.pack.findUniqueOrThrow({ where: { slug: 'autumn-market' } });
    expect(stored()).toContain(packKey(p.id, 1, 'files', `${sha(PNG)}.png`));
  });

  it('refuses a look that names a pack picture the pack does not carry, and draws or stores nothing', async () => {
    const doc = packWithPicture();
    doc.looks[0].compositions[0].elements.at(-1).ref = `pack:${'ab'.repeat(32)}`;
    const res = await upload(doc);
    expect(res.status).toBe(422);
    expect(res.body.problems.some((p: string) => /does not carry/.test(p))).toBe(true);
    expect(gateCalls).toHaveLength(0);
    expect((await publish(doc)).status).toBe(422);
    expect(stored()).toEqual([]);
  });
});

describe('POST /api/packs/publish', () => {
  it('writes the files under packs/<packId>/<version>/ first, then the rows, audited with the staff id; the pack starts hidden', async () => {
    const doc = pack();
    const res = await publish(doc);
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ kind: 'publish', status: 'done', result: { version: 1, pack: { slug: 'autumn-market', status: 'hidden' } }, error: null });
    const p = await s.prisma.pack.findUniqueOrThrow({ where: { slug: 'autumn-market' } });
    expect(p).toMatchObject({ name: 'Autumn market', status: 'hidden' });
    const v = await s.prisma.packVersion.findFirstOrThrow({ where: { packId: p.id }, include: { files: true } });
    expect(v).toMatchObject({ version: 1, publishedByStaffId: staffId });
    // the manifest is the document without its files' bytes
    expect((v.manifest as Json).files[0].data).toBeUndefined();
    expect((v.manifest as Json).looks).toHaveLength(2);
    const fileKey = packKey(p.id, 1, 'files', `${sha(PNG)}.png`);
    expect(v.files).toEqual([expect.objectContaining({ sha256: sha(PNG), kind: 'picture', size: PNG.length, licence: 'own-drawn', storageKey: fileKey })]);
    expect(Buffer.compare(s.storage.objects.get(fileKey)!.body, PNG)).toBe(0);
    const previews = v.previews as Json[];
    expect(previews).toHaveLength(compositions(doc));
    for (const x of previews) {
      expect(x.key).toMatch(new RegExp(`^packs/${p.id}/1/previews/[0-9a-f]{64}\\.jpg$`));
      expect(s.storage.objects.get(x.key)!.contentType).toBe('image/jpeg');
    }
    expect(stored().every((k) => k.startsWith(`packs/${p.id}/1/`))).toBe(true);
    const audit = await s.prisma.staffAuditLog.findMany({ where: { action: 'pack.publish' } });
    expect(audit).toEqual([expect.objectContaining({ staffId, companyId: null, detail: expect.objectContaining({ slug: 'autumn-market', version: 1, hash: v.hash }) })]);
    // the publish used the upload's gate answer when there was one; here it ran once
    expect(gateCalls).toHaveLength(1);
  });

  it('answers a published document with 409 before drawing anything, even when the gate answer is no longer kept', async () => {
    expect((await publish(pack())).body.status).toBe('done');
    s.deps.packGateCache.clear();
    const calls = gateCalls.length;
    const again = await publish(pack());
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already published as version 1/);
    expect(gateCalls).toHaveLength(calls);
  });

  it('fails the run with a general message when writing the files fails, leaves no Pack row and no file', async () => {
    const put = s.storage.putObject.bind(s.storage);
    let n = 0;
    // the first file is written, the second fails
    s.storage.putObject = async (key, body, type) => { if (n++ > 0) throw new Error('storage is down'); return put(key, body, type); };
    try {
      const res = await publish(pack());
      expect(res.body.status).toBe('failed');
      expect(res.body.error).toMatch(/^The publish failed on our side\. .*\(run [0-9a-f-]{36}\)\.$/);
      expect(res.body.error).not.toMatch(/storage is down/);
    } finally {
      s.storage.putObject = put;
    }
    expect(stored()).toEqual([]);
    expect(await rows()).toEqual({ packs: 0, versions: 0, files: 0 });
    expect((await s.api(cookies).get('/api/packs')).body).toEqual([]);
    expect(await s.prisma.staffAuditLog.count({ where: { action: 'pack.publish' } })).toBe(0);
  });

  it('a new pack whose slug is taken while its files are written fails, deletes the files it wrote, and the other pack stands', async () => {
    const other = await s.prisma.pack.create({ data: { slug: 'some-other-pack', name: 'Unrelated', description: '' } });
    s.storage.objects.set(`packs/${other.id}/1/files/keep.png`, { body: PNG, contentType: 'image/png' });
    const put = s.storage.putObject.bind(s.storage);
    let raced = false;
    s.storage.putObject = async (key, body, type) => {
      if (!raced) {
        raced = true;
        await s.prisma.pack.create({ data: { slug: 'autumn-market', name: 'The other one', description: '' } });
      }
      return put(key, body, type);
    };
    try {
      const res = await publish(pack());
      expect(res.body.status).toBe('failed');
      expect(res.body.error).toMatch(/got there first/);
    } finally {
      s.storage.putObject = put;
    }
    expect((await s.prisma.pack.findMany({ where: { slug: 'autumn-market' }, select: { name: true } }))).toEqual([{ name: 'The other one' }]);
    expect(await s.prisma.packVersion.count()).toBe(0);
    // what the run wrote is gone; nothing else was touched
    expect(stored()).toEqual([`packs/${other.id}/1/files/keep.png`]);
  });

  it('keeps the files when the transaction fails on the client after the database committed it', async () => {
    const tx = s.prisma.$transaction.bind(s.prisma);
    // the commit happens; its answer is lost on the way back
    (s.prisma as any).$transaction = async (...a: unknown[]) => { await (tx as any)(...a); throw new Error('Connection terminated unexpectedly'); };
    try {
      const res = await publish(pack());
      expect(res.body.status).toBe('failed');
      expect(res.body.error).toMatch(/^The publish failed on our side/);
    } finally {
      (s.prisma as any).$transaction = tx;
    }
    const p = await s.prisma.pack.findUniqueOrThrow({ where: { slug: 'autumn-market' }, include: { versions: { include: { files: true } } } });
    expect(p.versions).toHaveLength(1);
    const keys = [p.versions[0]!.files[0]!.storageKey, ...(p.versions[0]!.previews as Json[]).map((x) => x.key as string)];
    expect(stored()).toEqual(keys.sort());
  });

  it('keeps the files when the rows cannot be read after a failed transaction', async () => {
    const tx = s.prisma.$transaction.bind(s.prisma);
    const findFirst = s.prisma.packVersion.findFirst.bind(s.prisma.packVersion);
    (s.prisma as any).$transaction = async () => { throw new Error('Connection terminated unexpectedly'); };
    (s.prisma.packVersion as any).findFirst = async () => { throw new Error('the database is gone'); };
    try {
      expect((await publish(pack())).body.status).toBe('failed');
    } finally {
      (s.prisma as any).$transaction = tx;
      (s.prisma.packVersion as any).findFirst = findFirst;
    }
    expect(stored().length).toBeGreaterThan(0);
  });

  it('draws nothing again when the same document was just uploaded', async () => {
    await upload(pack());
    expect((await publish(pack())).body.status).toBe('done');
    expect(gateCalls).toHaveLength(1);
  });

  it('refuses to publish the same document again (same hash) with 409, and numbers a changed one max + 1', async () => {
    expect((await publish(pack())).body.status).toBe('done');
    const again = await publish(pack());
    expect(again.status).toBe(409);
    expect(again.body.error).toMatch(/already published as version 1/);
    // the bytes do not change the hash: the same document without a change is the same
    const changed = await publish(pack({ description: 'Warm looks for the season, again.' }));
    expect(changed.body.status).toBe('done');
    expect(changed.body.result.version).toBe(2);
    expect(await rows()).toEqual({ packs: 1, versions: 2, files: 2 });
    expect((await s.prisma.pack.findUniqueOrThrow({ where: { slug: 'autumn-market' } })).description).toBe('Warm looks for the season, again.');
  });

  it('a publish that loses the race for a version number fails, and the winner’s rows and files stand', async () => {
    expect((await publish(pack())).body.status).toBe('done');
    const p = await s.prisma.pack.findUniqueOrThrow({ where: { slug: 'autumn-market' } });
    // Another staff member publishes version 2 while this publish writes its files (after it chose version 2).
    const put = s.storage.putObject.bind(s.storage);
    let raced = false;
    s.storage.putObject = async (key, body, type) => {
      if (!raced) {
        raced = true;
        await s.prisma.packVersion.create({ data: { packId: p.id, version: 2, hash: 'f'.repeat(64), manifest: {}, previews: [] } });
      }
      return put(key, body, type);
    };
    try {
      const res = await publish(pack({ description: 'Another change.' }));
      expect(res.body.status).toBe('failed');
      expect(res.body.error).toMatch(/got there first/);
    } finally {
      s.storage.putObject = put;
    }
    const versions = await s.prisma.packVersion.findMany({ where: { packId: p.id }, orderBy: { version: 'asc' } });
    expect(versions.map((v) => [v.version, v.hash === 'f'.repeat(64)])).toEqual([[1, false], [2, true]]);
    expect(await s.prisma.staffAuditLog.count({ where: { action: 'pack.publish' } })).toBe(1);
    // an existing pack's version folder may hold the winner's files under the same names: nothing is deleted there
    expect(stored().some((k) => k.startsWith(`packs/${p.id}/2/`))).toBe(true);
  });

  it('refuses the whole pack when one composition fails the gate, and stores nothing', async () => {
    failing = new Set(['retail/statement/0']);
    const res = await publish(pack());
    expect(res.body.status).toBe('failed');
    expect(res.body.error).toMatch(/not published: 1 problem/);
    expect(res.body.problems).toEqual([expect.stringMatching(/^looks\["retail"\] statement 1 .*Stress copy: The text does not fit/)]);
    expect(res.body.previews.find((x: Json) => x.lookId === 'retail' && x.kind === 'statement' && x.index === 0)).toMatchObject({ passed: false });
    expect(stored()).toEqual([]);
    expect(await rows()).toEqual({ packs: 0, versions: 0, files: 0 });
    // and the upload says the same, with the failing composition's checks
    const up = await upload(pack());
    expect(up.body.status).toBe('done');
    expect(up.body.problems).toHaveLength(1);
    expect(up.body.previews.find((x: Json) => x.lookId === 'retail' && x.kind === 'statement' && x.index === 0)).toMatchObject({ passed: false });
  });

  it('refuses an invalid pack and a publish without confirm=true', async () => {
    const bad = await publish(pack({ version: 3 }));
    expect(bad.status).toBe(422);
    expect(bad.body.problems.some((p: string) => p.startsWith('version:'))).toBe(true);
    expect((await send('/api/packs/publish', pack(), {})).status).toBe(400);
    expect(gateCalls).toHaveLength(0);
    expect(await rows()).toEqual({ packs: 0, versions: 0, files: 0 });
  });
});

describe('runs in the background', () => {
  it('run one at a time: a publish waits for the check before it, then uses its answer', async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => { release = r; });
    const check = await send('/api/packs/upload', pack({ description: 'First.' }), {});
    const pub = await send('/api/packs/publish', pack({ description: 'Second.' }), { confirm: 'true' });
    expect([check.status, pub.status]).toEqual([202, 202]);
    await waitUntil('the check runs', async () => gateCalls.length === 1);
    expect((await s.api(cookies).get(`/api/packs/runs/${pub.body.runId}`)).body.status).toBe('queued');
    hold = null;
    release();
    expect((await finished(check.body.runId)).status).toBe('done');
    expect((await finished(pub.body.runId)).status).toBe('done');
    expect(gateCalls).toHaveLength(2);
  });

  it('on shutdown, fails the run in progress and the waiting ones, and stops the gate', async () => {
    // A publisher of its own: once stopped, it refuses every new run.
    const publisher = createPackPublisher({ ...s.deps, packGateCache: new Map() });
    hold = new Promise<void>(() => {});
    const a = await publisher.start(me(), 'check', pack());
    const b = await publisher.start(me(), 'check', pack({ description: 'Another.' }));
    await waitUntil('the gate runs', async () => gateCalls.length === 1);
    await publisher.shutdown(5000);
    for (const r of [a, b]) expect(await s.prisma.packPublishRun.findUniqueOrThrow({ where: { id: r.ok ? r.runId : '' } })).toMatchObject({ status: 'failed', error: SHUTTING_DOWN });
    expect(gateCalls[0]!.signal!.aborted).toBe(true);
    expect(gateCalls).toHaveLength(1);
  });

  it('marks every run a stopped staff process left queued or running as failed, and leaves finished ones', async () => {
    const data = { kind: 'check', slug: 'autumn-market', hash: 'a'.repeat(64), staffId };
    const queued = await s.prisma.packPublishRun.create({ data: { ...data, status: 'queued' } });
    const running = await s.prisma.packPublishRun.create({ data: { ...data, kind: 'publish', status: 'running', looksTotal: 8, looksDone: 3, currentLook: 'Retail' } });
    const done = await s.prisma.packPublishRun.create({ data: { ...data, status: 'done' } });
    expect(await failInterruptedRuns(s.prisma)).toBe(2);
    for (const r of [queued, running]) {
      expect((await s.api(cookies).get(`/api/packs/runs/${r.id}`)).body).toMatchObject({ status: 'failed', error: RESTARTED, finishedAt: expect.any(String) });
    }
    expect(RESTARTED).toBe('The staff app restarted during the check; upload the pack again');
    expect((await s.prisma.packPublishRun.findUniqueOrThrow({ where: { id: done.id } })).status).toBe('done');
  });
});

describe('a stop of the staff app', () => {
  it('refuses a new upload with 503 once the stop has begun, and records, queues and launches nothing', async () => {
    const t = await createStaffTestApp({ databaseUrl: testDatabaseUrl(), packGate: standInGate });
    try {
      const who = await t.signIn(await t.createStaff());
      await t.deps.packs.shutdown(1000);
      const form = new FormData();
      form.set('file', new File([JSON.stringify(pack())], 'pack.json', { type: 'application/json' }));
      const res = await t.app.request('/api/packs/upload', { method: 'POST', headers: { origin: STAFF_TEST_ORIGIN, cookie: who }, body: form });
      expect(res.status).toBe(503);
      expect(((await res.json()) as Json).error).toBe(STOPPING);
      expect(await t.prisma.packPublishRun.count()).toBe(0);
      expect(gateCalls).toHaveLength(0);
    } finally {
      await t.close();
    }
  });

  it('refuses a start the stop lands in the middle of, and leaves no run queued', async () => {
    const publisher = createPackPublisher({ ...s.deps, packGateCache: new Map() });
    // the stop begins while the start is still validating the document
    const starting = publisher.start(me(), 'check', pack());
    const stopped = publisher.shutdown(1000);
    expect(await starting).toEqual({ ok: false, status: 503, problems: [STOPPING] });
    await stopped;
    await publisher.idle();
    expect(await s.prisma.packPublishRun.count({ where: { status: { in: ['queued', 'running'] } } })).toBe(0);
    expect(gateCalls).toHaveLength(0);
  });

  it('fails, rather than queues, a run whose row was written just as the stop began', async () => {
    let publisher!: ReturnType<typeof createPackPublisher>;
    let stopped: Promise<void> | null = null;
    // The run's row is written, and the stop begins before start() goes on.
    const runs = new Proxy(s.prisma.packPublishRun, {
      get(target, key) {
        if (key === 'create') {
          return async (args: Parameters<typeof target.create>[0]) => {
            const row = await target.create(args);
            stopped = publisher.shutdown(1000);
            return row;
          };
        }
        const v = Reflect.get(target, key);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const prisma = new Proxy(s.prisma, {
      get(target, key) {
        if (key === 'packPublishRun') return runs;
        const v = Reflect.get(target, key);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    publisher = createPackPublisher({ ...s.deps, prisma, packGateCache: new Map() });
    expect(await publisher.start(me(), 'check', pack())).toEqual({ ok: false, status: 503, problems: [STOPPING] });
    await stopped;
    await publisher.idle();
    const rows = await s.prisma.packPublishRun.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'failed', error: SHUTTING_DOWN, finishedAt: expect.any(Date) });
    expect(gateCalls).toHaveLength(0);
  });

  it('is given longer to stop by the staff container than it waits', () => {
    const compose = fs.readFileSync(path.join(ROOT, 'deploy', 'docker-compose.yml'), 'utf8');
    const staff = compose.slice(compose.indexOf('\n  staff:'), compose.indexOf('\n  postgres:'));
    const grace = /stop_grace_period: (\d+)s/.exec(staff);
    expect(grace, 'the staff service sets stop_grace_period').not.toBeNull();
    // the wait, then disconnecting from the database and exiting
    expect(Number(grace![1]) * 1000).toBeGreaterThanOrEqual(SHUTDOWN_MS + 10_000);
  });

  // A stand-in for the real gate's Chrome: launching takes until `launched` resolves, and only then can the gate see the stop and close
  // it (the real gate's finally). Nothing here races the stop signal, as Chrome's launch does not.
  function slowLaunchGate(launched: Promise<void>, chrome: { up: boolean; closed: boolean }) {
    return async (req: GateRequest): Promise<CompositionGate[]> => {
      gateCalls.push(req);
      await launched;
      chrome.up = true;
      try {
        if (req.signal?.aborted) throw req.signal.reason;
        return [];
      } finally {
        chrome.closed = true;
      }
    };
  }

  it('waits for a Chrome still launching, then closes it, before it returns', async () => {
    let launch!: () => void;
    const chrome = { up: false, closed: false };
    const publisher = createPackPublisher({ ...s.deps, packGate: slowLaunchGate(new Promise<void>((r) => { launch = r; }), chrome), packGateCache: new Map() });
    const r = await publisher.start(me(), 'check', pack());
    await waitUntil('the gate starts', async () => gateCalls.length === 1);
    let returned = false;
    const stopped = publisher.shutdown(5000).then(() => { returned = true; });
    await new Promise((res) => setTimeout(res, 100));
    // the run is already failed, but Chrome is still launching: the stop has not returned
    expect(returned).toBe(false);
    launch();
    await stopped;
    expect(chrome).toEqual({ up: true, closed: true });
    expect(await s.prisma.packPublishRun.findUniqueOrThrow({ where: { id: r.ok ? r.runId : '' } })).toMatchObject({ status: 'failed', error: SHUTTING_DOWN });
  });

  it('gives up waiting for a launch that never ends, so a stop never hangs', async () => {
    const chrome = { up: false, closed: false };
    const publisher = createPackPublisher({ ...s.deps, packGate: slowLaunchGate(new Promise<void>(() => {}), chrome), packGateCache: new Map() });
    await publisher.start(me(), 'check', pack());
    await waitUntil('the gate starts', async () => gateCalls.length === 1);
    const at = Date.now();
    await publisher.shutdown(300);
    expect(Date.now() - at).toBeLessThan(2000);
    expect(chrome.up).toBe(false);
  });
});

describe('the time caps', () => {
  // An app of its own with short caps (the default ones are an hour for a run and ten minutes for a look).
  let t: Awaited<ReturnType<typeof createStaffTestApp>>;
  let tCookies: string;
  const tSend = async (url: string, doc: unknown, fields: Record<string, string> = {}) => {
    const form = new FormData();
    form.set('file', new File([JSON.stringify(doc)], 'pack.json', { type: 'application/json' }));
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    const res = await t.app.request(url, { method: 'POST', headers: { origin: STAFF_TEST_ORIGIN, cookie: tCookies }, body: form });
    return { status: res.status, body: await res.json() as Json };
  };
  beforeAll(async () => {
    t = await createStaffTestApp({ databaseUrl: testDatabaseUrl(), packGate: standInGate, packRunLimits: { runMs: 400, lookMs: 250, putSettleMs: 3000 } });
  });
  beforeEach(async () => {
    t.reset();
    tCookies = await t.signIn(await t.createStaff());
  });
  afterAll(async () => { await t?.close(); });

  it('fails a run whose look takes too long, and stops the gate', async () => {
    atLook = () => new Promise<void>(() => {});
    const res = await tSend('/api/packs/upload', pack());
    expect(res.status).toBe(202);
    const run = await finished(res.body.runId as string, t, tCookies);
    const first = pack().looks[0].name;
    expect(run).toMatchObject({ status: 'failed', progress: { looksDone: 0, currentLook: first } });
    expect(run.error).toMatch(new RegExp(`^Checking the look "${first}" took longer than 1 second, so the check was stopped and its Chrome closed`));
    expect(gateCalls[0]!.signal!.aborted).toBe(true);
  });

  it('fails a publish over the whole cap and deletes the files it wrote, waiting for an upload still in flight', async () => {
    const put = t.storage.putObject.bind(t.storage);
    // the first file is written; the next one lands only after the cap has stopped the run, and must not outlive the cleanup
    let n = 0;
    t.storage.putObject = (key, body, type) => (n++ === 0 ? put(key, body, type) : new Promise<void>((r) => setTimeout(() => r(put(key, body, type)), 900)));
    try {
      const res = await tSend('/api/packs/publish', pack(), { confirm: 'true' });
      expect(res.status).toBe(202);
      const run = await finished(res.body.runId as string, t, tCookies);
      expect(run.status).toBe('failed');
      expect(run.error).toMatch(/^The publish took longer than 1 second, so it was stopped\. /);
    } finally {
      t.storage.putObject = put;
    }
    expect(n).toBeGreaterThanOrEqual(2);
    expect([...t.storage.objects.keys()]).toEqual([]);
    expect(await t.prisma.pack.count()).toBe(0);
    // the next run is not held up by the stopped one
    const next = await tSend('/api/packs/upload', pack());
    expect((await finished(next.body.runId as string, t, tCookies)).status).toBe('done');
  });
});

describe('listing, hiding and the stored previews', () => {
  it('lists a pack with its versions, serves each stored sample picture, and lists or hides the pack (audited)', async () => {
    await publish(pack());
    const list = await s.api(cookies).get('/api/packs');
    expect(list.status).toBe(200);
    expect(list.body).toEqual([expect.objectContaining({ slug: 'autumn-market', status: 'hidden', versions: [expect.objectContaining({ version: 1, files: 1 })] })]);
    const first = list.body[0].versions[0].previews[0];
    expect(first.url).toBe('/api/packs/autumn-market/versions/1/previews/0');
    const img = await s.app.request(first.url, { headers: { cookie: cookies } });
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/jpeg');
    expect(Buffer.from(await img.arrayBuffer()).subarray(0, 3)).toEqual(JPEG.subarray(0, 3));
    expect((await s.api(cookies).get('/api/packs/autumn-market/versions/1/previews/999')).status).toBe(404);
    expect((await s.api(cookies).get('/api/packs/autumn-market/versions/2/previews/0')).status).toBe(404);
    expect((await s.api(cookies).get('/api/packs/autumn-market/versions/1/previews/..%2F..%2Fx')).status).toBe(404);

    const listed = await s.api(cookies).post('/api/packs/autumn-market/status', { status: 'listed' });
    expect(listed.body).toEqual({ slug: 'autumn-market', status: 'listed' });
    expect((await s.api(cookies).post('/api/packs/autumn-market/status', { status: 'hidden' })).body.status).toBe('hidden');
    expect((await s.api(cookies).post('/api/packs/autumn-market/status', { status: 'deleted' })).status).toBe(400);
    expect((await s.api(cookies).post('/api/packs/nope/status', { status: 'listed' })).status).toBe(404);
    const audit = await s.prisma.staffAuditLog.findMany({ where: { action: 'pack.status' }, orderBy: { at: 'asc' } });
    expect(audit.map((a) => [a.staffId, (a.detail as Json).to])).toEqual([[staffId, 'listed'], [staffId, 'hidden']]);
  });

  it('refuses to list a pack that has no version (nothing to import), and hides one', async () => {
    await s.prisma.pack.create({ data: { slug: 'empty-pack', name: 'Empty', description: '' } });
    const res = await s.api(cookies).post('/api/packs/empty-pack/status', { status: 'listed' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no published version/);
    expect((await s.prisma.pack.findUniqueOrThrow({ where: { slug: 'empty-pack' } })).status).toBe('hidden');
    expect((await s.api(cookies).post('/api/packs/empty-pack/status', { status: 'hidden' })).status).toBe(200);
  });

  it('does not serve a stored preview that is not a JPEG', async () => {
    await publish(pack());
    const v = await s.prisma.packVersion.findFirstOrThrow();
    const key = (v.previews as Json[])[0]!.key;
    s.storage.objects.set(key, { body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), contentType: 'image/jpeg' });
    expect((await s.api(cookies).get('/api/packs/autumn-market/versions/1/previews/0')).status).toBe(500);
  });
});

describe('the gate\'s Chrome', () => {
  it('is the one CHROME_PATH names in the staff app\'s settings', async () => {
    const publisher = createPackPublisher({ ...s.deps, packGate: standInGate, packGateCache: new Map(), config: { ...s.config, chromePath: '/opt/test-chrome/chrome' } });
    const r = await publisher.start({ id: staffId, email: 'ops@qerr.test', name: 'Ops', role: 'admin' }, 'check', pack());
    expect(r.ok).toBe(true);
    await publisher.idle();
    expect(gateCalls.map((c) => c.chromePath)).toEqual(['/opt/test-chrome/chrome']);
  });
});
