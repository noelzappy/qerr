import { describe, expect, it } from 'vitest';
import { createRenderQueue, submit } from './services/render-queue.js';
import { setRenderLimits, withRenderSlot } from './services/render-limit.js';

// A job that runs until the test lets it finish, and notes when it started.
function job(log: string[], name: string) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  return { run: async () => { log.push(name); await gate; return name; }, release };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 5));
// The queue over a plain function instead of the lock, so a test can look at the order alone.
const plain = () => createRenderQueue({ run: (fn) => fn() });

describe('the render queue', () => {
  it('within one company, runs previews before gate jobs before posts, first come first served within a class', async () => {
    const q = plain(), log: string[] = [];
    const first = job(log, 'first'), g1 = job(log, 'g1'), p1 = job(log, 'p1'), b1 = job(log, 'b1'), p2 = job(log, 'p2'), b2 = job(log, 'b2');
    const results = [
      q.submit({ companyId: 'b', class: 'preview' }, first.run),
      q.submit({ companyId: 'b', class: 'gate' }, g1.run),
      q.submit({ companyId: 'b', class: 'preview' }, p1.run),
      q.submit({ companyId: 'b', class: 'post' }, b1.run),
      q.submit({ companyId: 'b', class: 'preview' }, p2.run),
      q.submit({ companyId: 'b', class: 'post' }, b2.run),
    ];
    // Everything arrived in one tick, so the order is by class and arrival: the previews first, then the gate, then the posts.
    for (const j of [first, p1, p2, g1, b1, b2]) { await tick(); j.release(); }
    expect((await Promise.all(results)).map((r) => r.status)).toEqual(Array(6).fill('done'));
    expect(log).toEqual(['first', 'p1', 'p2', 'g1', 'b1', 'b2']);
  });

  it('puts a preview that arrives while a post of its company is waiting ahead of it, and never stops one that is running', async () => {
    const q = plain(), log: string[] = [];
    const running = job(log, 'running'), post = job(log, 'post'), preview = job(log, 'preview');
    const r1 = q.submit({ companyId: 'b', class: 'post' }, running.run);
    await tick();
    const r2 = q.submit({ companyId: 'b', class: 'post' }, post.run);
    const r3 = q.submit({ companyId: 'b', class: 'preview' }, preview.run);
    await tick();
    expect(log).toEqual(['running']);
    running.release(); await tick();
    expect(log).toEqual(['running', 'preview']);
    preview.release(); await tick(); post.release();
    expect((await Promise.all([r1, r2, r3])).map((r) => r.status)).toEqual(['done', 'done', 'done']);
    expect(log).toEqual(['running', 'preview', 'post']);
  });

  it('replaces a waiting job with a newer one of the same company and key: the older is superseded and never runs', async () => {
    const q = plain(), log: string[] = [];
    const busy = job(log, 'busy'), old = job(log, 'old'), fresh = job(log, 'fresh'), otherCompany = job(log, 'other'), noKey = job(log, 'nokey');
    const rb = q.submit({ companyId: 'a', class: 'post' }, busy.run);
    await tick();
    const ro = q.submit({ companyId: 'a', class: 'preview', supersedeKey: 'k' }, old.run);
    const rx = q.submit({ companyId: 'b', class: 'preview', supersedeKey: 'k' }, otherCompany.run);
    const rn = q.submit({ companyId: 'a', class: 'preview' }, noKey.run);
    const rf = q.submit({ companyId: 'a', class: 'preview', supersedeKey: 'k' }, fresh.run);
    expect(await ro).toEqual({ status: 'superseded' });
    expect(q.pending()).toBe(3);
    for (const j of [busy, otherCompany, noKey, fresh]) { await tick(); j.release(); }
    expect((await Promise.all([rb, rx, rn, rf])).map((r) => r.status)).toEqual(['done', 'done', 'done', 'done']);
    expect(log).not.toContain('old');
    expect(log).toEqual(['busy', 'other', 'nokey', 'fresh']);
  });

  it('does not cancel a job that is already running when a newer one with its key arrives', async () => {
    const q = plain(), log: string[] = [];
    const a = job(log, 'a'), b = job(log, 'b');
    const ra = q.submit({ companyId: 'x', class: 'preview', supersedeKey: 'k' }, a.run);
    await tick();
    const rb = q.submit({ companyId: 'x', class: 'preview', supersedeKey: 'k' }, b.run);
    a.release(); await tick(); b.release();
    expect(await ra).toEqual({ status: 'done', value: 'a' });
    expect(await rb).toEqual({ status: 'done', value: 'b' });
  });

  it('drops a job whose deadline has passed when its turn comes, without running it', async () => {
    let clock = 1000;
    const q = createRenderQueue({ run: (fn) => fn(), now: () => clock });
    const log: string[] = [];
    const busy = job(log, 'busy'), stale = job(log, 'stale'), live = job(log, 'live'), none = job(log, 'none');
    const r0 = q.submit({ companyId: 'b', class: 'post' }, busy.run);
    await tick();
    const r1 = q.submit({ companyId: 'b', class: 'preview', deadline: 1500 }, stale.run);
    const r2 = q.submit({ companyId: 'b', class: 'preview', deadline: 5000 }, live.run);
    const r3 = q.submit({ companyId: 'b', class: 'gate' }, none.run);
    clock = 2000;
    busy.release(); await tick(); live.release(); await tick(); none.release();
    expect(await r1).toEqual({ status: 'expired' });
    expect((await Promise.all([r0, r2, r3])).map((r) => r.status)).toEqual(['done', 'done', 'done']);
    expect(log).toEqual(['busy', 'live', 'none']);
  });

  it('rejects a job that throws and goes on with the next', async () => {
    const q = plain();
    const bad = q.submit({ companyId: 'b', class: 'post' }, async () => { throw new Error('boom'); });
    const good = q.submit({ companyId: 'b', class: 'post' }, async () => 7);
    await expect(bad).rejects.toThrow('boom');
    expect(await good).toEqual({ status: 'done', value: 7 });
    expect(q.pending()).toBe(0);
  });

  it('shares the render limit of the rest of the app: a queued job never overlaps one that takes a slot directly', async () => {
    let active = 0, peak = 0;
    const work = async () => { active++; peak = Math.max(peak, active); await tick(); active--; };
    await Promise.all([
      withRenderSlot(work), submit({ companyId: 'b', class: 'preview' }, work), withRenderSlot(work), submit({ companyId: 'b', class: 'post' }, work),
    ]);
    expect(peak).toBe(1);
  });

  it('with RENDER_CONCURRENCY at 2, runs two jobs at once with the rest of the app, never three', async () => {
    setRenderLimits({ concurrency: 2, queueMax: 50 });
    try {
      let active = 0, peak = 0;
      const work = async () => { active++; peak = Math.max(peak, active); await tick(); await tick(); active--; };
      await Promise.all([
        withRenderSlot(work), submit({ companyId: 'b', class: 'preview' }, work), withRenderSlot(work), submit({ companyId: 'b', class: 'post' }, work),
        submit({ companyId: 'b', class: 'gate' }, work), withRenderSlot(work),
      ]);
      expect(peak).toBe(2);
    } finally {
      setRenderLimits({ concurrency: 1, queueMax: 50 });
    }
  });

  it('hands as many waiting jobs to the limit as its concurrency allows, in class order', async () => {
    const q = createRenderQueue({ run: (fn) => fn(), concurrency: () => 2 }), log: string[] = [];
    const g = job(log, 'gate'), p = job(log, 'preview'), b = job(log, 'post');
    const results = [q.submit({ companyId: 'b', class: 'gate' }, g.run), q.submit({ companyId: 'b', class: 'preview' }, p.run), q.submit({ companyId: 'b', class: 'post' }, b.run)];
    await tick();
    expect(log).toEqual(['preview', 'gate']);
    p.release();
    await tick();
    expect(log).toEqual(['preview', 'gate', 'post']);
    g.release(); b.release();
    expect((await Promise.all(results)).map((r) => r.status)).toEqual(['done', 'done', 'done']);
  });

  it('answers busy at once, without running it, when RENDER_QUEUE_MAX jobs already wait', async () => {
    const q = createRenderQueue({ run: (fn) => fn(), concurrency: () => 1, queueMax: () => 2, queueMaxPerCompany: () => 2 }), log: string[] = [];
    const a = job(log, 'a'), b = job(log, 'b'), c = job(log, 'c'), d = job(log, 'd');
    const ra = q.submit({ companyId: 'b', class: 'preview' }, a.run);
    await tick();
    const rb = q.submit({ companyId: 'b', class: 'preview' }, b.run);
    const rc = q.submit({ companyId: 'b', class: 'preview' }, c.run);
    const rd = q.submit({ companyId: 'b', class: 'preview' }, d.run);
    expect(await rd).toEqual({ status: 'busy' });
    for (const j of [a, b, c]) { j.release(); await tick(); }
    expect((await Promise.all([ra, rb, rc])).map((r) => r.status)).toEqual(['done', 'done', 'done']);
    expect(log).toEqual(['a', 'b', 'c']);
  });

  describe('company turns', () => {
    const mk = (opts: { queueMax?: number; perCompany?: number } = {}) => createRenderQueue({
      run: (fn) => fn(), concurrency: () => 1,
      ...(opts.queueMax !== undefined ? { queueMax: () => opts.queueMax! } : {}),
      ...(opts.perCompany !== undefined ? { queueMaxPerCompany: () => opts.perCompany! } : {}),
    });
    // Submits jobs that finish at once and records the order they started in.
    const drain = async (q: ReturnType<typeof mk>, subs: Array<[string, string, 'post' | 'preview' | 'gate']>) => {
      const order: string[] = [];
      const rs = subs.map(([co, name, cls]) => q.submit({ companyId: co, class: cls }, async () => { order.push(name); await tick(); return name; }));
      await Promise.all(rs);
      return order;
    };

    it('runs the first job of a company that submits after another company submitted five, second, not sixth', async () => {
      const q = mk();
      const order = await drain(q, [...[1, 2, 3, 4, 5].map((n) => ['A', `a${n}`, 'post'] as [string, string, 'post']), ['B', 'b1', 'post']]);
      expect(order).toEqual(['a1', 'b1', 'a2', 'a3', 'a4', 'a5']);
    });

    it('takes A, B, C in turn when each has three jobs', async () => {
      const q = mk();
      const subs: Array<[string, string, 'post']> = [];
      for (const co of ['A', 'B', 'C']) for (let i = 1; i <= 3; i++) subs.push([co, `${co}${i}`, 'post']);
      expect(await drain(q, subs)).toEqual(['A1', 'B1', 'C1', 'A2', 'B2', 'C2', 'A3', 'B3', 'C3']);
    });

    it('lets the company served longest ago go first, a company never served counting as oldest', async () => {
      const q = mk();
      expect(await drain(q, [['A', 'a1', 'post'], ['A', 'a2', 'post']])).toEqual(['a1', 'a2']);
      // A was served; B and C never were. B arrived first, so B, then C, then A.
      expect(await drain(q, [['A', 'a3', 'post'], ['B', 'b1', 'post'], ['C', 'c1', 'post']])).toEqual(['b1', 'c1', 'a3']);
    });

    it('takes companies in turn before classes: a preview from B goes after one post of A, not after all of them', async () => {
      const q = mk();
      expect(await drain(q, [['A', 'a1', 'post'], ['A', 'a2', 'post'], ['B', 'b-prev', 'preview'], ['A', 'a3', 'post']])).toEqual(['a1', 'b-prev', 'a2', 'a3']);
    });

    it("draws a company's own preview ahead of its own waiting posts", async () => {
      const q = mk();
      expect(await drain(q, [['A', 'a1', 'post'], ['A', 'a2', 'post'], ['A', 'a-prev', 'preview'], ['A', 'a-gate', 'gate']])).toEqual(['a-prev', 'a-gate', 'a1', 'a2']);
    });

    it('with two companies backlogged with posts, draws a preview of either, or of a third, within one round of turns', async () => {
      const q = mk(), log: string[] = [];
      const running = job(log, 'a1');
      const r0 = q.submit({ companyId: 'A', class: 'post' }, running.run);
      await tick();
      // A's and C's posts keep coming (the job runner refills them); B and A each ask for a preview.
      const all: Array<Promise<unknown>> = [];
      const add = (co: string, name: string, cls: 'post' | 'preview') => all.push(q.submit({ companyId: co, class: cls }, async () => { log.push(name); await tick(); return name; }));
      for (let n = 2; n <= 6; n++) add('A', `a${n}`, 'post');
      for (let n = 1; n <= 5; n++) add('C', `c${n}`, 'post');
      add('B', 'b-prev', 'preview');
      add('A', 'a-prev', 'preview');
      running.release();
      await Promise.all([r0, ...all]);
      // After a1: C's turn, B's turn (its preview), then A's turn takes A's own preview before its posts.
      expect(log.slice(0, 4)).toEqual(['a1', 'c1', 'b-prev', 'a-prev']);
      // A and C still alternate after that.
      expect(log.slice(4)).toEqual(['c2', 'a2', 'c3', 'a3', 'c4', 'a4', 'c5', 'a5', 'a6']);
    });

    it('keeps first come first served within one company', async () => {
      const q = mk();
      expect(await drain(q, [['A', 'a1', 'post'], ['A', 'a2', 'post'], ['A', 'a3', 'post']])).toEqual(['a1', 'a2', 'a3']);
    });

    it('does not let a supersede key of A replace the same key of B', async () => {
      const q = mk(), log: string[] = [];
      const busy = job(log, 'busy'), a = job(log, 'a'), b = job(log, 'b'), a2 = job(log, 'a2');
      const r0 = q.submit({ companyId: 'A', class: 'post' }, busy.run);
      await tick();
      const ra = q.submit({ companyId: 'A', class: 'preview', supersedeKey: 'x' }, a.run);
      const rb = q.submit({ companyId: 'B', class: 'preview', supersedeKey: 'x' }, b.run);
      expect(q.pending()).toBe(2);
      const ra2 = q.submit({ companyId: 'A', class: 'preview', supersedeKey: 'x' }, a2.run);
      expect(await ra).toEqual({ status: 'superseded' });
      for (const j of [busy, b, a2]) { await tick(); j.release(); }
      expect((await Promise.all([r0, rb, ra2])).map((r) => r.status)).toEqual(['done', 'done', 'done']);
      expect(log).toEqual(['busy', 'b', 'a2']);
    });

    it('answers a company that fills its own cap busy while another company can still queue', async () => {
      const q = mk({ queueMax: 6, perCompany: 2 }), log: string[] = [];
      const run = job(log, 'run'), a1 = job(log, 'a1'), a2 = job(log, 'a2'), a3 = job(log, 'a3'), b1 = job(log, 'b1');
      const r0 = q.submit({ companyId: 'A', class: 'post' }, run.run);
      await tick();
      const ra1 = q.submit({ companyId: 'A', class: 'preview' }, a1.run);
      const ra2 = q.submit({ companyId: 'A', class: 'preview' }, a2.run);
      expect(await q.submit({ companyId: 'A', class: 'preview' }, a3.run)).toEqual({ status: 'busy' });
      const rb1 = q.submit({ companyId: 'B', class: 'preview' }, b1.run);
      expect(q.pending()).toBe(3);
      for (const j of [run, b1, a1, a2]) { await tick(); j.release(); }
      expect((await Promise.all([r0, ra1, ra2, rb1])).map((r) => r.status)).toEqual(['done', 'done', 'done', 'done']);
      expect(log).toEqual(['run', 'b1', 'a1', 'a2']);
      expect(log).not.toContain('a3');
    });

    it('with no cap options, takes the process-wide cap from setRenderLimits: its own setting, else half of RENDER_QUEUE_MAX', async () => {
      const fill = async (): Promise<string> => {
        const q = createRenderQueue({ run: (fn) => fn(), concurrency: () => 1 }), log: string[] = [];
        const first = job(log, 'first'), more = [1, 2, 3, 4].map((n) => job(log, `m${n}`));
        q.submit({ companyId: 'A', class: 'post' }, first.run);
        await tick();
        const rs = more.map((j) => q.submit({ companyId: 'A', class: 'preview' }, j.run));
        await tick();
        const n = q.pending();
        first.release(); for (const j of more) { await tick(); j.release(); }
        await Promise.all(rs);
        return String(n);
      };
      try {
        setRenderLimits({ concurrency: 1, queueMax: 10 });
        expect(await fill()).toBe('4');
        setRenderLimits({ concurrency: 1, queueMax: 6 });
        expect(await fill()).toBe('3');
        setRenderLimits({ concurrency: 1, queueMax: 10, queueMaxPerCompany: 2 });
        expect(await fill()).toBe('2');
      } finally {
        setRenderLimits({ concurrency: 1, queueMax: 50 });
      }
    });

    it('never answers a post busy, and does not count posts against the limits previews and checks are held to', async () => {
      const q = mk({ queueMax: 2, perCompany: 1 }), log: string[] = [];
      const run = job(log, 'run'), posts = [1, 2, 3].map((n) => job(log, `post${n}`)), prev = job(log, 'prev'), other = job(log, 'other');
      const r0 = q.submit({ companyId: 'A', class: 'post' }, run.run);
      await tick();
      const rp = posts.map((j) => q.submit({ companyId: 'A', class: 'post' }, j.run));
      // Three posts of A wait, past both limits; a preview of A and one of B still find room, and a second preview of A does not.
      const rv = q.submit({ companyId: 'A', class: 'preview' }, prev.run);
      const ro = q.submit({ companyId: 'B', class: 'preview' }, other.run);
      expect(await q.submit({ companyId: 'A', class: 'preview' }, async () => 'x')).toEqual({ status: 'busy' });
      expect(q.pending()).toBe(5);
      for (const j of [run, other, prev, ...posts]) { await tick(); j.release(); }
      expect((await Promise.all([r0, ...rp, rv, ro])).map((r) => r.status)).toEqual(Array(6).fill('done'));
      expect(log).toEqual(['run', 'other', 'prev', 'post1', 'post2', 'post3']);
    });

    it('with RENDER_QUEUE_MAX at 0, refuses every preview and still draws every post', async () => {
      const q = mk({ queueMax: 0, perCompany: 1 }), log: string[] = [];
      const run = job(log, 'run'), post = job(log, 'post');
      const r0 = q.submit({ companyId: 'A', class: 'post' }, run.run);
      await tick();
      const r1 = q.submit({ companyId: 'A', class: 'post' }, post.run);
      expect(await q.submit({ companyId: 'B', class: 'preview' }, async () => 'x')).toEqual({ status: 'busy' });
      run.release(); await tick(); post.release();
      expect((await Promise.all([r0, r1])).map((r) => r.status)).toEqual(['done', 'done']);
    });

    it('with RENDER_QUEUE_MAX at 0, draws a preview when a slot is free and nothing waits, and refuses one that would have to wait', async () => {
      const q = mk({ queueMax: 0, perCompany: 1 }), log: string[] = [];
      const first = job(log, 'first');
      const r1 = q.submit({ companyId: 'B', class: 'preview' }, first.run);
      expect(await q.submit({ companyId: 'B', class: 'preview' }, async () => 'x')).toEqual({ status: 'busy' });
      await tick();
      expect(log).toEqual(['first']);
      first.release();
      expect(await r1).toEqual({ status: 'done', value: 'first' });
      await tick();
      expect(await q.submit({ companyId: 'C', class: 'gate' }, async () => 'free')).toEqual({ status: 'done', value: 'free' });
    });

    it('defaults the per-company cap to half the global one, rounded up', async () => {
      const q = mk({ queueMax: 5 }), log: string[] = [];
      const run = job(log, 'run'), subs = [1, 2, 3, 4].map((n) => job(log, `a${n}`));
      q.submit({ companyId: 'A', class: 'post' }, run.run);
      await tick();
      const rs = subs.map((j) => q.submit({ companyId: 'A', class: 'gate' }, j.run));
      expect(await rs[3]).toEqual({ status: 'busy' });
      expect(q.pending()).toBe(3);
      for (const j of [run, ...subs.slice(0, 3)]) { await tick(); j.release(); }
      expect((await Promise.all(rs.slice(0, 3))).map((r) => r.status)).toEqual(['done', 'done', 'done']);
    });
  });
});
