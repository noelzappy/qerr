// The views that look across batches, mounted at /api/overview: the home page (counts, what is up next, the setup steps),
// the publishing calendar and the channel list in the sidebar. Read only; everyone signed in may read them.
import { Hono } from 'hono';
import { z } from 'zod';
import type { Post } from '@prisma/client';
import { brandInfoFor } from '../brand.js';
import { brandDirFor } from '../services/brand-settings.js';
import type { AppEnv, Deps } from '../deps.js';
import { readQuery } from '../http.js';
import { requireCompany } from '../middleware.js';
import { getSetting, SETTING_BUDGET, spentThisMonth } from '../services/ai-config.js';
import { NETWORK_NAMES } from '../services/batches.js';
import { postSummary } from '../services/post-view.js';
import { setupStatus } from '../services/setup-status.js';
import { splitNetworks } from '../services/post-model.js';
import { dbFor, companyScope, storageOf } from '../scope.js';
import type { Storage } from '../storage/types.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const calendarQuery = z.object({
  from: z.string().regex(DATE),
  to: z.string().regex(DATE),
  network: z.enum(NETWORK_NAMES).optional(),
}).strict();

// Today's date where the brand is, as YYYY-MM-DD.
export function todayIn(timeZone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const addDays = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

type PostWithBatch = Post & { batch: { id: string; title: string; status: string; timezone: string; defaultNetworks: string[] }; deliveries: Array<{ network: string; mode: string; status: string; bufferStatus: string | null }> };

// The networks a post goes to: its batch's networks without the ones it skips.
const networksOf = (p: PostWithBatch) => { const { skip } = splitNetworks(p.networks); return p.batch.defaultNetworks.filter((n) => !skip.includes(n)); };

async function item(storage: Storage, p: PostWithBatch) {
  return {
    ...(await postSummary(storage, p)),
    batch: { id: p.batch.id, title: p.batch.title, status: p.batch.status, timezone: p.batch.timezone },
    networks: networksOf(p),
    deliveries: p.deliveries.map((d) => ({ network: d.network, mode: d.mode, status: d.status, bufferStatus: d.bufferStatus })),
  };
}

const include = {
  batch: { select: { id: true, title: true, status: true, timezone: true, defaultNetworks: true } },
  deliveries: { select: { network: true, mode: true, status: true, bufferStatus: true } },
} as const;

export function overviewRoutes(deps: Deps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  app.use('*', ...requireCompany(deps));

  app.get('/calendar', async (c) => {
    const q = readQuery(c, calendarQuery);
    const span = (Date.parse(`${q.to}T00:00:00Z`) - Date.parse(`${q.from}T00:00:00Z`)) / 86_400_000;
    if (!(span >= 0 && span <= 62)) return c.json({ error: 'Ask for at most 62 days at a time, from before to' }, 400);
    const posts = await dbFor(deps, companyScope(c)).post.findMany({
      where: { status: { not: 'removed' }, date: { gte: q.from, lte: q.to }, ...(q.network ? { batch: { defaultNetworks: { has: q.network } } } : {}) },
      include, orderBy: [{ date: 'asc' }, { time: 'asc' }, { position: 'asc' }], take: 500,
    }) as PostWithBatch[];
    const list = q.network ? posts.filter((p) => networksOf(p).includes(q.network!)) : posts;
    return c.json({ posts: await Promise.all(list.map((p) => item(storageOf(deps, companyScope(c)), p))) });
  });

  app.get('/channels', async (c) => {
    const today = todayIn(brandInfoFor(await brandDirFor(deps, companyScope(c))).timezone, deps.now());
    const [routes, upcoming] = await Promise.all([
      dbFor(deps, companyScope(c)).channelRoute.findMany({ select: { network: true, channelName: true } }),
      dbFor(deps, companyScope(c)).post.findMany({ where: { status: { not: 'removed' }, date: { gte: today } }, select: { date: true, networks: true, batch: { select: { defaultNetworks: true } } } }),
    ]);
    const counts = new Map<string, number>();
    for (const p of upcoming) for (const n of networksOf(p as unknown as PostWithBatch)) counts.set(n, (counts.get(n) ?? 0) + 1);
    return c.json({
      upcoming: upcoming.length,
      // The date of the next planned post, for the calendar's "go there"
      next: upcoming.reduce<string | null>((min, p) => (min === null || p.date < min ? p.date : min), null),
      channels: NETWORK_NAMES.map((network) => {
        const r = routes.find((x) => x.network === network);
        return { network, connected: !!r, channelName: r?.channelName ?? null, upcoming: counts.get(network) ?? 0 };
      }),
    });
  });

  app.get('/home', async (c) => {
    const user = c.get('user');
    const now = deps.now();
    const today = todayIn(brandInfoFor(await brandDirFor(deps, companyScope(c))).timezone, now);
    const weekEnd = addDays(today, 6);
    const [upNext, weekCount, awaiting, upcomingCount, failed] = await Promise.all([
      dbFor(deps, companyScope(c)).post.findMany({ where: { status: { not: 'removed' }, date: { gte: today } }, include, orderBy: [{ date: 'asc' }, { time: 'asc' }, { position: 'asc' }], take: 6 }) as Promise<PostWithBatch[]>,
      dbFor(deps, companyScope(c)).post.count({ where: { status: { not: 'removed' }, date: { gte: today, lte: weekEnd } } }),
      dbFor(deps, companyScope(c)).post.count({ where: { status: 'draft', batch: { status: { in: ['draft', 'in_review'] } } } }),
      dbFor(deps, companyScope(c)).post.count({ where: { status: { not: 'removed' }, date: { gte: today } } }),
      dbFor(deps, companyScope(c)).delivery.count({ where: { OR: [{ status: { in: ['failed', 'unknown'] } }, { bufferStatus: 'failed' }] } }),
    ]);
    const role = c.get('member').role;
    const isAdmin = role === 'owner' || role === 'admin';
    let setup: Array<{ key: string; title: string; detail: string; to: string; done: boolean; missing?: 'provider' | 'budget' | 'account' | 'routes' | null }> = [];
    let spend: { spentUsd: number; monthlyBudgetUsd: number | null } | null = null;
    if (isAdmin) {
      // The same reading of the setup as the guided setup's (services/setup-status.ts), plus the lines only Home lists (the logo, the team).
      const [st, users, invites, budget, spent] = await Promise.all([
        setupStatus(companyScope(c), deps),
        // the company's people, not every account on the platform
        dbFor(deps, companyScope(c)).membership.count({ where: { user: { disabled: false } } }),
        dbFor(deps, companyScope(c)).invite.count(),
        getSetting<unknown>(companyScope(c), deps, SETTING_BUDGET, null),
        spentThisMonth(companyScope(c), deps),
      ]);
      const s = st.steps;
      // Which half of the AI step is still open: the step is done only with a provider ticked for drafting and a monthly budget above zero.
      const aiMissing = s.ai.missing;
      // Which half of the channels step is still open: a Buffer account first, then a channel for at least one network.
      const channelsMissing = s.channels.accounts === 0 ? 'account' : s.channels.routes === 0 ? 'routes' : null;
      spend = { spentUsd: spent, monthlyBudgetUsd: typeof budget === 'number' ? budget : null };
      setup = [
        // A provider that is there but not ticked for drafting is named as such: "add a provider" would mislead.
        s.ai.missing === 'provider' && s.ai.providers > 0
          ? { key: 'ai', title: 'Tick a provider for drafting', detail: 'Your AI provider is not used for drafting yet. In Settings, AI, tick "Drafting batches" on it, and set a monthly budget if there is none.', to: '/settings/ai', done: false, missing: aiMissing }
          : { key: 'ai', title: 'Add an AI provider and a monthly budget', detail: 'A model drafts your templates and posts from your website and facts. It does not run until a monthly budget is set.', to: '/settings/ai', done: s.ai.done, missing: aiMissing },
        { key: 'brand', title: 'Set up your brand', detail: 'Name, website, colours and voice.', to: '/settings/brand', done: s.brand.done },
        { key: 'logo', title: 'Upload your logo', detail: 'Posts carry your logo; images are made once it is here.', to: '/settings/brand#logos', done: s.brand.logo },
        { key: 'templates', title: 'Choose your templates', detail: 'The designs your posts are drawn with: drafted from your website, or picked by hand.', to: '/templates', done: s.templates.done },
        { key: 'channels', title: 'Connect your channels', detail: channelsMissing === 'account' ? 'Connect Buffer: add the API key of the account that holds your channels.' : 'Buffer is connected - now choose a channel for each network.', to: channelsMissing === 'account' ? '/settings/channels#accounts' : '/settings/channels', done: s.channels.done, missing: channelsMissing },
        { key: 'occasions', title: 'Mark the occasions you post about', detail: 'Holidays and dates of your own that the AI plans posts around.', to: '/calendar', done: s.occasions.done },
        { key: 'library', title: 'Add your facts and pictures', detail: 'Confirmed facts and your pictures are all the AI may use.', to: '/library', done: s.library.done },
        { key: 'team', title: 'Invite your team', detail: 'Editors draft and review; admins also change settings.', to: '/settings/team', done: users > 1 || invites > 0 },
        { key: 'batch', title: 'Plan your first posts', detail: 'Draft a month of posts with AI or start a batch by hand.', to: '/create', done: s.batch.done },
      ];
    }
    return c.json({
      today,
      counts: { thisWeek: weekCount, awaitingApproval: awaiting, upcoming: upcomingCount, deliveryProblems: failed },
      upNext: await Promise.all(upNext.map((p) => item(storageOf(deps, companyScope(c)), p))),
      setup,
      spend,
    });
  });

  return app;
}
