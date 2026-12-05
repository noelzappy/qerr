// The vault: confirmed facts, figures, news, photos and screens the posts are written from. Editors and admins.
//
// Trust rule: only a person signed in can make an item "confirmed" (POST /:id/confirm). No create or update body may
// carry a status, and code that adds items (research, imports) goes through createVaultItemFromSystem, which always
// writes "unconfirmed".
//
// Usage rules (services/rules.ts): every item is created with its rule row in the same write. PATCH /:id/rule changes it (owner or
// admin; audited rule.update). A fact's wording fields and a picture's placement fields are fields of POST / and PATCH /:id:
// mustInclude, mustAvoid, placements and topics are rules (owner or admin), presentation, preferredKinds and priority are not.
import { revokeApprovalsFor } from '../services/approval-revoke.js';
import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { audit } from '../audit.js';
import type { AppEnv, Deps } from '../deps.js';
import { HttpError, notFound, pageQuery, readQuery, validate } from '../http.js';
import { requireCompany } from '../middleware.js';
import { LICENCES, publicVaultItem, staleFigureDays, VAULT_KINDS } from '../services/vault.js';
import { staleInfo } from '../services/vault-rules.js';
import { describeError, logger } from '../log.js';
import { FACT_FIELDS, itemRuleFields, newVaultItemRules, PICTURE_FIELDS, rulesFor, type ItemFieldInput } from '../services/rules.js';
import { privateKey, StorageError } from '../storage/types.js';
import { framingOfBytes, phoneFramedOf } from '../services/screen-framing.js';
import { cutoutProblem, imageFacts, pictureSizeProblem } from '../services/image-header.js';
import { graphicUsage } from '../services/graphics.js';
import type { Prisma } from '@prisma/client';
import { actorOf, dbFor, companyScope, storageOf, type CompanyScope } from '../scope.js';

const MAX_FILE_BYTES = 15 * 1024 * 1024;
// Set by the system or by the confirm routes, never by a request body.
const SYSTEM_FIELDS = ['status', 'confirmed', 'confirmedById', 'confirmedAt', 'fileKey', 'fileName', 'contentType', 'size', 'createdById', 'deletedAt', 'id', 'width', 'height', 'companyId'];

const date = z.union([z.iso.datetime({ offset: true }), z.iso.date()]).nullable();
const httpUrl = z.string().trim().max(2000).refine((v) => /^https?:\/\//i.test(v) && URL.canParse(v), 'Enter a full address starting with http:// or https://');
const tag = z.string().trim().min(1).max(40);

const fields = {
  kind: z.enum(VAULT_KINDS),
  title: z.string().trim().min(1, 'A title is required').max(200),
  body: z.string().max(20_000),
  sourceUrl: httpUrl.nullable(),
  sourceNotes: z.string().max(20_000).nullable(),
  recordedAt: date,
  tags: z.array(tag).max(30).transform((t) => [...new Set(t)]),
  licence: z.enum(LICENCES).nullable(),
  licenceNotes: z.string().max(2000).nullable(),
  peoplePresent: z.boolean(),
  consentRecorded: z.boolean(),
  tintable: z.boolean(),
  // checked by the rule contract's validators (services/rules.ts itemRuleFields), which give each problem its field
  presentation: z.unknown(), preferredKinds: z.unknown(), mustInclude: z.unknown(), mustAvoid: z.unknown(), priority: z.unknown(),
  placements: z.unknown(), topics: z.unknown(),
};
const RULE_FIELD_KEYS: readonly string[] = [...FACT_FIELDS, ...PICTURE_FIELDS];
const ruleFieldsOf = (b: Record<string, unknown>): ItemFieldInput => Object.fromEntries(RULE_FIELD_KEYS.filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
// A picture's role: an ordinary photo, a cut-out or a graphic. It is chosen when the item is made and may be changed later
// (marking a picture as a brand graphic); a cut-out or graphic always has its file checked for it (image-header.ts cutoutProblem).
const PICTURE_ROLES = ['photo', 'cutout', 'graphic'] as const;
const createBody = z.object({ ...fields, body: fields.body.optional(), role: z.enum(PICTURE_ROLES) }).partial().required({ kind: true, title: true }).strict();
const updateBody = z.object({ ...fields, role: z.enum(PICTURE_ROLES) }).partial().strict();

const listQuery = pageQuery.extend({
  kind: z.enum(VAULT_KINDS).optional(),
  status: z.enum(['confirmed', 'unconfirmed']).optional(),
  tag: z.string().trim().max(40).optional(),
  q: z.string().trim().max(200).optional(),
  stale: z.enum(['true', 'false']).optional(),
  // Both picture kinds (photo and screen) at once, for the image library. An explicit kind still narrows it.
  images: z.enum(['true', 'false']).optional(),
  // photo | cutout | graphic: which kind of picture (screens count as photos).
  role: z.enum(PICTURE_ROLES).optional(),
  // Adds a short-lived signed address for each item's file, so a grid of pictures needs one request, not one per tile.
  withFileUrls: z.enum(['true', 'false']).optional(),
});

// Fields whose change means the facts are no longer what a person confirmed.
const CONFIRMED_FIELDS = ['kind', 'role', 'title', 'body', 'sourceUrl', 'recordedAt'] as const;

const toDate = (v: string | null | undefined): Date | null | undefined => (v === undefined ? undefined : v === null ? null : new Date(v));
const same = (a: unknown, b: unknown) => (a instanceof Date || b instanceof Date ? (a as Date | null)?.getTime() === (b as Date | null)?.getTime() : a === b);

async function readVaultBody<T>(c: { req: { json(): Promise<unknown> } }, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { throw new HttpError(400, 'The request body must be JSON'); }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const forbidden = SYSTEM_FIELDS.filter((f) => f in (raw as object));
    if (forbidden.length) throw new HttpError(422, `These fields cannot be set here: ${forbidden.join(', ')}. Confirming an item is done with the confirm button by a signed-in person.`, { fields: forbidden });
  }
  return validate(schema, raw);
}

// Image type from the first bytes, never from the file name or the type the browser claimed.
export function sniffImage(buf: Buffer): { type: string; ext: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { type: 'image/jpeg', ext: 'jpg' };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { type: 'image/png', ext: 'png' };
  if (buf.length >= 6 && ['GIF87a', 'GIF89a'].includes(buf.subarray(0, 6).toString('latin1'))) return { type: 'image/gif', ext: 'gif' };
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { type: 'image/webp', ext: 'webp' };
  return null;
}

// A stored name: letters, digits, dot, dash and underscore only, with the extension the bytes say.
function safeName(original: string, ext: string): string {
  const base = original.split(/[\\/]/).pop() ?? '';
  const stem = base.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'file';
  return `${stem}.${ext}`;
}


export function vaultRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));

  const live = async (scope: CompanyScope, id: string) => {
    const item = await dbFor(deps, scope).vaultItem.findUnique({ where: { id } });
    if (!item || item.deletedAt) throw notFound('Vault item not found');
    return item;
  };
  // An item is shown with what its usage rule makes of it (a window that has ended makes it stale).
  const ruleOf = (scope: CompanyScope, id: string) => dbFor(deps, scope).usageRule.findUnique({ where: { vaultItemId: id } });
  const view = async (scope: CompanyScope, item: Parameters<typeof publicVaultItem>[0]) => publicVaultItem(item, await ruleOf(scope, item.id), deps.now(), await staleFigureDays(scope, deps));

  const FILE_URL_TTL_SECONDS = 300;
  const listView = async (scope: CompanyScope, items: Array<Parameters<typeof publicVaultItem>[0]>, withFileUrls: boolean, now: Date, days: number) => {
    const rules = new Map((await dbFor(deps, scope).usageRule.findMany({ where: { vaultItemId: { in: items.map((i) => i.id) } } })).map((r) => [r.vaultItemId, r]));
    return Promise.all(items.map(async (i) => {
      const out = publicVaultItem(i, rules.get(i.id) ?? null, now, days);
      if (!withFileUrls || !i.fileKey) return out;
      let fileUrl: string | null = null;
      try {
        fileUrl = await storageOf(deps, scope).presignGet(i.fileKey, FILE_URL_TTL_SECONDS);
      } catch (err) {
        // The grid still shows the item with a placeholder, but a signing fault must show in the logs, not only as a grey box.
        logger.warn('media.sign_failed', { itemId: i.id, error: describeError(err) });
      }
      return { ...out, fileUrl };
    }));
  };

  app.get('/', async (c) => {
    const q = readQuery(c, listQuery);
    const withUrls = q.withFileUrls === 'true';
    const where: Prisma.VaultItemWhereInput = { deletedAt: null };
    if (q.kind) where.kind = q.kind;
    else if (q.images === 'true') where.kind = { in: ['photo', 'screen'] };
    if (q.role) where.role = q.role;
    if (q.status) where.status = q.status;
    if (q.tag) where.tags = { has: q.tag };
    if (q.q) where.OR = [{ title: { contains: q.q, mode: 'insensitive' } }, { body: { contains: q.q, mode: 'insensitive' } }];
    const days = await staleFigureDays(companyScope(c), deps);
    const now = deps.now();
    const orderBy = { updatedAt: 'desc' as const };
    if (q.stale) {
      // Staleness depends on the clock and a setting, so it is decided here; the vault is small.
      const all = await dbFor(deps, companyScope(c)).vaultItem.findMany({ where, orderBy, take: 5000, include: { rule: true } });
      const wanted = all.filter((i) => staleInfo(i, i.rule, now, days).stale === (q.stale === 'true')).map(({ rule: _rule, ...i }) => i);
      const items = wanted.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
      return c.json({ items: await listView(companyScope(c), items, withUrls, now, days), total: wanted.length, page: q.page, pageSize: q.pageSize });
    }
    const [items, total] = await Promise.all([
      dbFor(deps, companyScope(c)).vaultItem.findMany({ where, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      dbFor(deps, companyScope(c)).vaultItem.count({ where }),
    ]);
    return c.json({ items: await listView(companyScope(c), items, withUrls, now, days), total, page: q.page, pageSize: q.pageSize });
  });

  // How many pictures of each role there are, for the labels of the switch on the Pictures page.
  app.get('/counts', async (c) => {
    const rows = await dbFor(deps, companyScope(c)).vaultItem.groupBy({ by: ['role'], where: { deletedAt: null, kind: { in: ['photo', 'screen'] } }, _count: { _all: true } });
    const out: Record<string, number> = { photo: 0, cutout: 0, graphic: 0 };
    for (const r of rows) out[r.role] = r._count._all;
    return c.json(out);
  });

  // The compact list the look editor uses to offer a brand's cut-outs and graphics. Only items with a file; a signed, short-lived
  // address for the thumbnail (the file itself: there is no separate thumbnail yet).
  app.get('/graphics', async (c) => {
    const q = readQuery(c, z.object({ role: z.enum(['cutout', 'graphic']).optional() }));
    const rows = await dbFor(deps, companyScope(c)).vaultItem.findMany({
      where: { deletedAt: null, kind: 'photo', fileKey: { not: null }, role: q.role ?? { in: ['cutout', 'graphic'] } },
      orderBy: { title: 'asc' }, take: 500,
    });
    const items = await Promise.all(rows.map(async (i) => {
      let thumbnailUrl: string | null = null;
      try { thumbnailUrl = await storageOf(deps, companyScope(c)).presignGet(i.fileKey!, FILE_URL_TTL_SECONDS); } catch (err) { logger.warn('media.sign_failed', { itemId: i.id, error: describeError(err) }); }
      return { id: i.id, name: i.title, role: i.role, tintable: i.tintable, w: i.width, h: i.height, status: i.status, thumbnailUrl };
    }));
    return c.json({ items });
  });

  app.get('/:id', async (c) => c.json({ item: await view(companyScope(c), await live(companyScope(c), c.req.param('id'))) }));

  app.post('/', async (c) => {
    const actor = c.get('user');
    const b = await readVaultBody(c, createBody);
    if (b.role && b.role !== 'photo' && b.kind !== 'photo') throw new HttpError(422, 'Only a picture item can be a cut-out or a graphic', { fields: ['role'] });
    const role = b.role ?? 'photo';
    // the item with its default rule and placements, and the wording and placement fields the request sets on them
    const defaults = await newVaultItemRules(b.kind!, role);
    const fields = await itemRuleFields(
      { kind: b.kind!, role, presentation: '', preferredKinds: [], mustInclude: [], mustAvoid: [], priority: 'normal', placements: defaults.placements, topics: [] },
      ruleFieldsOf(b), { kind: b.kind!, role }, actorOf(c).role,
    );
    const item = await dbFor(deps, companyScope(c)).vaultItem.create({
      data: {
        ...defaults, ...fields.data,
        companyId: companyScope(c).companyId, kind: b.kind!, title: b.title!, body: b.body ?? '', sourceUrl: b.sourceUrl ?? null, sourceNotes: b.sourceNotes ?? null,
        recordedAt: toDate(b.recordedAt) ?? null,
        tags: b.tags ?? [], role, tintable: b.role === 'graphic' ? (b.tintable ?? false) : false, licence: b.licence ?? null, licenceNotes: b.licenceNotes ?? null,
        peoplePresent: b.peoplePresent ?? false, consentRecorded: b.consentRecorded ?? false,
        status: 'unconfirmed', createdById: actor.id,
      },
    });
    await audit(companyScope(c), deps, actor, 'vault.create', 'vault_item', item.id, { kind: item.kind, role: item.role, title: item.title, source: 'person', status: 'unconfirmed', ...(fields.changed.length ? { fields: fields.after } : {}) });
    return c.json({ item: await view(companyScope(c), item) }, 201);
  });

  app.patch('/:id', async (c) => {
    const actor = c.get('user');
    const existing = await live(companyScope(c), c.req.param('id'));
    const b = await readVaultBody(c, updateBody);
    const role = b.role ?? existing.role;
    if (role !== 'photo' && (b.kind ?? existing.kind) !== 'photo') throw new HttpError(422, 'Only a picture item can be a cut-out or a graphic', { fields: [b.role ? 'role' : 'kind'] });
    if (b.tintable !== undefined && role !== 'graphic') throw new HttpError(422, 'Only a graphic can be marked as recolourable', { fields: ['tintable'] });
    if (b.role && b.role !== existing.role) {
      // the file it already has must suit its new role (a transparent PNG or WebP of a usable size)
      if (b.role !== 'photo' && existing.fileKey) {
        const why = cutoutProblem(imageFacts(await storageOf(deps, companyScope(c)).getObject(existing.fileKey)), b.role);
        if (why) throw new HttpError(422, why, { fields: ['role'] });
      }
      // only a graphic is ever recoloured
      if (b.role !== 'graphic' && existing.tintable) b.tintable = false;
    }
    const fields = await itemRuleFields(existing, ruleFieldsOf(b), { kind: b.kind ?? existing.kind, role }, actorOf(c).role);
    const data: Record<string, unknown> = { ...fields.data };
    const changed: string[] = [...fields.changed];
    for (const [k, v] of Object.entries(b)) {
      if (v === undefined || RULE_FIELD_KEYS.includes(k)) continue;
      const next = k === 'recordedAt' ? toDate(v as string | null) : v;
      if (k === 'tags' ? JSON.stringify(next) === JSON.stringify(existing.tags) : same((existing as Record<string, unknown>)[k], next)) continue;
      data[k] = next;
      changed.push(k);
    }
    // Why a confirmed item drops back to unconfirmed: a person vouched for the words and figures as they were. If the
    // facts change, that vouching no longer applies, and the item must be confirmed again before posts can rely on it.
    const reset = existing.status === 'confirmed' && changed.some((k) => (CONFIRMED_FIELDS as readonly string[]).includes(k));
    if (reset) Object.assign(data, { status: 'unconfirmed', confirmedById: null, confirmedAt: null });
    const item = changed.length ? await dbFor(deps, companyScope(c)).vaultItem.update({ where: { id: existing.id }, data }) : existing;
    if (changed.length) await revokeApprovalsFor(companyScope(c), deps, actor, item.id, 'The vault item was edited');
    if (changed.length) {
      await audit(companyScope(c), deps, actor, 'vault.update', 'vault_item', item.id, {
        title: item.title, changed, ...(reset ? { unconfirmed: true } : {}), ...(fields.changed.length ? { before: fields.before, after: fields.after } : {}),
      });
    }
    return c.json({ item: await view(companyScope(c), item) });
  });

  // The item's usage rule: keys left out keep their stored value. Owner or admin; audited rule.update with before and after. Posts
  // already approved are not changed here: the checks before every send refuse one that no longer passes.
  app.patch('/:id/rule', async (c) => {
    let raw: unknown;
    try { raw = await c.req.json(); } catch { throw new HttpError(400, 'The request body must be JSON'); }
    const rule = await rulesFor(deps).setVaultRule(companyScope(c), actorOf(c), c.req.param('id'), raw);
    return c.json({ item: await view(companyScope(c), await live(companyScope(c), rule.vaultItemId!)) });
  });

  app.delete('/:id', async (c) => {
    const actor = c.get('user');
    const item = await live(companyScope(c), c.req.param('id'));
    // A cut-out or graphic that a post or a look still draws cannot be removed: the image would silently disappear from it.
    if (item.role !== 'photo') {
      const used = await graphicUsage(companyScope(c), deps, item.id);
      if (used.length) throw new HttpError(409, `"${item.title}" is still used by ${used.join(' and ')}. Take it out of ${used.length > 1 ? 'those' : 'that'} first, then delete it.`, { usedBy: used });
    }
    await dbFor(deps, companyScope(c)).vaultItem.update({ where: { id: item.id }, data: { deletedAt: deps.now() } });
    await revokeApprovalsFor(companyScope(c), deps, actor, item.id, 'The vault item was deleted');
    await audit(companyScope(c), deps, actor, 'vault.delete', 'vault_item', item.id, { kind: item.kind, title: item.title });
    return c.json({ ok: true });
  });

  app.post('/:id/restore', async (c) => {
    const actor = c.get('user');
    const item = await dbFor(deps, companyScope(c)).vaultItem.findUnique({ where: { id: c.req.param('id') } });
    if (!item) throw notFound('Vault item not found');
    if (!item.deletedAt) return c.json({ item: await view(companyScope(c), item) });
    const restored = await dbFor(deps, companyScope(c)).vaultItem.update({ where: { id: item.id }, data: { deletedAt: null } });
    await audit(companyScope(c), deps, actor, 'vault.restore', 'vault_item', item.id, { kind: item.kind, title: item.title });
    return c.json({ item: await view(companyScope(c), restored) });
  });

  // The one place an item becomes confirmed, and only for the person making this request.
  app.post('/:id/confirm', async (c) => {
    const actor = c.get('user');
    const item = await live(companyScope(c), c.req.param('id'));
    const done = await dbFor(deps, companyScope(c)).vaultItem.update({ where: { id: item.id }, data: { status: 'confirmed', confirmedById: actor.id, confirmedAt: deps.now() } });
    await audit(companyScope(c), deps, actor, 'vault.confirm', 'vault_item', item.id, { kind: item.kind, title: item.title });
    return c.json({ item: await view(companyScope(c), done) });
  });

  app.post('/:id/unconfirm', async (c) => {
    const actor = c.get('user');
    const item = await live(companyScope(c), c.req.param('id'));
    const done = await dbFor(deps, companyScope(c)).vaultItem.update({ where: { id: item.id }, data: { status: 'unconfirmed', confirmedById: null, confirmedAt: null } });
    await revokeApprovalsFor(companyScope(c), deps, actor, item.id, 'The vault item was unconfirmed');
    await audit(companyScope(c), deps, actor, 'vault.unconfirm', 'vault_item', item.id, { kind: item.kind, title: item.title });
    return c.json({ item: await view(companyScope(c), done) });
  });

  // Reads the uploaded picture and checks it for its role, with the same words whether it is only checked or stored.
  async function readPicture(c: Context<AppEnv>, role: string) {
    let form: Record<string, unknown>;
    try { form = await c.req.parseBody(); } catch { throw new HttpError(400, 'Send the file as multipart form data in a field named "file"'); }
    const file = form.file;
    if (!(file instanceof File)) throw new HttpError(400, 'Send the file as multipart form data in a field named "file"');
    if (file.size === 0) throw new HttpError(400, 'The file is empty');
    if (file.size > MAX_FILE_BYTES) throw new HttpError(413, 'The file is larger than 15 MB');
    const bytes = Buffer.from(await file.arrayBuffer());
    const kind = sniffImage(bytes);
    if (!kind) throw new HttpError(415, 'Only JPG, PNG, WebP and GIF images are accepted');
    const facts = imageFacts(bytes);
    const tooLarge = pictureSizeProblem(facts);
    if (tooLarge) throw new HttpError(415, tooLarge);
    if (role === 'cutout' || role === 'graphic') {
      const why = cutoutProblem(facts, role);
      if (why) throw new HttpError(415, why);
    }
    return { file, bytes, kind, facts };
  }

  // Checks a file for a role without storing anything, so the upload page can refuse it before it makes an item for it.
  app.post('/file-check', async (c) => {
    const { role } = readQuery(c, z.object({ role: z.enum(PICTURE_ROLES).default('photo') }));
    const { kind, facts } = await readPicture(c, role);
    return c.json({ ok: true, type: kind.type, width: facts?.width ?? null, height: facts?.height ?? null });
  });

  app.post('/:id/file', async (c) => {
    const actor = c.get('user');
    const item = await live(companyScope(c), c.req.param('id'));
    if (item.kind !== 'photo' && item.kind !== 'screen') throw new HttpError(422, 'Only photos and screens can have a file');
    const { file, bytes, kind, facts } = await readPicture(c, item.role);
    const sha = createHash('sha256').update(bytes).digest('hex');
    const name = safeName(file.name, kind.ext);
    // The same bytes under the same name keep the stored key (only a key under this company's vault); anything else gets a fresh
    // unguessable key.
    const leaf = `${sha.slice(0, 16)}-${name}`;
    const key = item.fileKey?.startsWith(`${companyScope(c).companyId}/vault/`) && item.fileKey.endsWith(`/${leaf}`) ? item.fileKey : privateKey(companyScope(c), 'vault', item.id, leaf);
    if (key !== item.fileKey) await storageOf(deps, companyScope(c)).putObject(key, bytes, kind.type);
    // A new file is new material: a person confirmed the old one, not this.
    const reset = item.status === 'confirmed' && key !== item.fileKey;
    const done = await dbFor(deps, companyScope(c)).vaultItem.update({
      where: { id: item.id },
      data: { fileKey: key, fileName: name, contentType: kind.type, size: bytes.length, width: facts?.width ?? null, height: facts?.height ?? null, phoneFramed: item.kind === 'screen' ? phoneFramedOf(await framingOfBytes(bytes)) : null, ...(reset ? { status: 'unconfirmed', confirmedById: null, confirmedAt: null } : {}) },
    });
    if (item.fileKey && item.fileKey !== key) {
      await storageOf(deps, companyScope(c)).deleteObject(item.fileKey).catch((e) => logger.warn('vault.old_file_not_deleted', { itemId: item.id, message: String((e as Error).message).slice(0, 200) }));
    }
    if (key !== item.fileKey) await revokeApprovalsFor(companyScope(c), deps, actor, item.id, 'The vault file was replaced');
    await audit(companyScope(c), deps, actor, 'vault.file', 'vault_item', item.id, { title: item.title, fileName: name, contentType: kind.type, size: bytes.length, replaced: !!item.fileKey, ...(reset ? { unconfirmed: true } : {}) });
    return c.json({ item: await view(companyScope(c), done) });
  });

  app.get('/:id/file-url', async (c) => {
    const item = await live(companyScope(c), c.req.param('id'));
    if (!item.fileKey) throw notFound('This item has no file');
    const ttl = 300;
    // A key outside this company's prefix is refused by the company's storage: it answers as a missing file, never a signed link.
    const url = await storageOf(deps, companyScope(c)).presignGet(item.fileKey, ttl).catch((err: unknown) => {
      if (err instanceof StorageError && err.code === 'not_found') throw notFound('This item has no file');
      throw err;
    });
    return c.json({ url, expiresAt: new Date(deps.now().getTime() + ttl * 1000).toISOString() });
  });

  return app;
}
