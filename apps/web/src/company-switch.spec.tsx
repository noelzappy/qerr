// Where a signed-in person lands by company, and what switching company does (web/src/lib/company.ts). Pure: no browser needed.
import { describe, expect, it, vi } from 'vitest';
import { activeElsewhere, companyPath, isCompanyAdmin, landingFor, switchCompany, CREATE_COMPANY_PATH, HOME_PATH, PICK_COMPANY_PATH, WAITING_PATH } from '../web/src/lib/company';
import { meFrom, type CompanyInfo } from '../web/src/api';

const co = (id: string, over: Partial<CompanyInfo> = {}): CompanyInfo => ({ id, name: `Company ${id}`, slug: id, role: 'editor', status: 'active', ...over });

describe('landing after sign-in', () => {
  it('sends a person with several companies and none chosen to the picker', () => {
    expect(landingFor({ companies: [co('a'), co('b')], active: null })).toEqual({ kind: 'go', to: PICK_COMPANY_PATH });
  });
  it('selects the only company automatically', () => {
    expect(landingFor({ companies: [co('a')], active: null })).toEqual({ kind: 'select', companyId: 'a' });
    // a waiting company is selected too: it opens the waiting page afterwards
    expect(landingFor({ companies: [co('w', { status: 'waiting' })], active: null })).toEqual({ kind: 'select', companyId: 'w' });
  });
  it('sends a person with no company to create one', () => {
    expect(landingFor({ companies: [], active: null })).toEqual({ kind: 'go', to: CREATE_COMPANY_PATH });
  });
  it('lets an active company through and sends a waiting, declined or disabled one to the waiting page', () => {
    const a = co('a');
    expect(landingFor({ companies: [a, co('b')], active: a })).toEqual({ kind: 'stay' });
    for (const status of ['waiting', 'declined', 'disabled'] as const) {
      const c = co('x', { status });
      expect(landingFor({ companies: [c, a], active: c })).toEqual({ kind: 'go', to: WAITING_PATH });
    }
  });
});

describe('the waiting page', () => {
  it('offers the person\'s active companies when the one they work in is not active (approved one, waiting in another)', () => {
    const waiting = co('w', { status: 'waiting' });
    const approved = co('a', { name: 'Approved' });
    const declined = co('d', { status: 'declined' });
    expect(activeElsewhere({ companies: [waiting, approved, declined], active: waiting }).map((c) => c.id)).toEqual(['a']);
    expect(activeElsewhere({ companies: [waiting, declined], active: waiting })).toEqual([]);
  });
});

describe('switching company', () => {
  it('posts the choice, clears the company caches, reloads who the person is and lands on Home', async () => {
    const order: string[] = [];
    const post = vi.fn(async () => { order.push('post'); });
    const to = await switchCompany(co('b'), { post, clearCaches: () => { order.push('clear'); }, navigate: (p) => { order.push(`go ${p}`); }, refresh: async () => { order.push('refresh'); } });
    expect(post).toHaveBeenCalledWith('/api/session/company', { companyId: 'b' });
    expect(order).toEqual(['post', 'clear', `go ${HOME_PATH}`, 'refresh']);
    expect(to).toBe(HOME_PATH);
  });
  it('opens the waiting page for a company that is not active', async () => {
    const go = vi.fn();
    const deps = { post: async () => {}, clearCaches: () => {}, navigate: go, refresh: async () => {} };
    expect(await switchCompany(co('w', { status: 'waiting' }), deps)).toBe(WAITING_PATH);
    expect(go).toHaveBeenCalledWith(WAITING_PATH);
    expect(companyPath(co('d', { status: 'declined' }))).toBe(WAITING_PATH);
  });
  it('keeps the old company and its caches when the server refuses', async () => {
    const clearCaches = vi.fn();
    await expect(switchCompany(co('b'), { post: async () => { throw new Error('Not found'); }, clearCaches, navigate: () => {}, refresh: async () => {} })).rejects.toThrow('Not found');
    expect(clearCaches).not.toHaveBeenCalled();
  });
});

describe('company caches', () => {
  it('clearCompanyCaches forgets the swatches, the sample answers and the other module caches', async () => {
    const { clearCompanyCaches, COMPANY_CACHE_RESETS } = await import('../web/src/lib/company-caches');
    const { resetSwatchesCache } = await import('../web/src/pages/settings/looks/design-colours');
    expect(COMPANY_CACHE_RESETS).toContain(resetSwatchesCache);
    expect(COMPANY_CACHE_RESETS.length).toBeGreaterThanOrEqual(5);
    // swatches: after a reset the next useSwatches call must load again, which shows as a request for the brand.
    const calls: string[] = [];
    const { api } = await import('../web/src/api');
    const spy = vi.spyOn(api, 'get').mockImplementation(async (u: string) => { calls.push(u); return { palette: {} } as never; });
    const { loadSwatches } = await import('../web/src/pages/settings/looks/design-colours');
    await loadSwatches();
    await loadSwatches();
    expect(calls).toHaveLength(1);
    clearCompanyCaches();
    await loadSwatches();
    expect(calls).toHaveLength(2);
    spy.mockRestore();
  });
});

describe('every module-level cache is accounted for', () => {
  // Files under web/src that keep module-level state holding no company data, and why. Anything else that keeps module-level state
  // must have its reset in COMPANY_CACHE_RESETS (lib/company-caches.ts).
  const NOT_COMPANY_DATA: Record<string, string> = {
    'api.ts': 'the company this tab names in its requests, set by the session provider',
    'hooks/use-unsaved-guard.tsx': 'the open forms of this page',
    'lib/theme.ts': 'theme listeners',
    'lib/countries.ts': 'the browser\'s country names',
    'pages/library/upload-rows.ts': 'a counter for row keys',
    'pages/settings/looks/design/ElementPane.tsx': 'a fixed list',
    'pages/settings/looks/settings/groups.ts': 'a fixed list',
    'pages/settings/looks/look-model.ts': 'a fixed list',
    'pages/settings/looks/settings/fine-controls.ts': 'WeakMaps keyed by the composition object itself',
    'pages/settings/looks/settings/load-fonts.ts': 'shipped font families already added to the page',
    'pages/settings/looks/use-design-preview.ts': 'whether this server has a renderer (a 501), not company data',
    'pages/settings/brand/currency.ts': 'fixed lists',
    'pages/settings/font-source.tsx': 'the Google Fonts catalogue and the engine\'s shipped font library',
    'pages/setup/StepBrand.tsx': 'whether this server has the suggestion route',
  };
  it('finds no module-level let, Map or Set outside the cache list and the files named as holding no company data', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = path.resolve(import.meta.dirname, '../web/src');
    const listed = fs.readFileSync(path.join(root, 'lib/company-caches.ts'), 'utf8');
    const cacheFiles = new Set([...listed.matchAll(/from '(?:\.\.\/|@\/)([^']+)'/g)].map((m) => m[1]!));
    const stateful: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(e.name) && /^(export )?(let |(const|var) \w+(: [^=]+)? = new (Map|Set|WeakMap|WeakSet)\b)/m.test(fs.readFileSync(full, 'utf8'))) {
          stateful.push(path.relative(root, full).split(path.sep).join('/'));
        }
      }
    };
    walk(root);
    expect(stateful).toContain('pages/batches/editor/use-design-samples.ts');
    const unaccounted = stateful.filter((f) => !NOT_COMPANY_DATA[f] && !cacheFiles.has(f.replace(/\.tsx?$/, '')));
    expect(unaccounted).toEqual([]);
  });
  it('forgets the post editor\'s design pictures, which are drawn with the company\'s brand', async () => {
    const { COMPANY_CACHE_RESETS } = await import('../web/src/lib/company-caches');
    const { resetDesignSamplesCache } = await import('../web/src/pages/batches/editor/use-design-samples');
    expect(COMPANY_CACHE_RESETS).toContain(resetDesignSamplesCache);
  });
});

describe('caches follow the session', () => {
  const person = (id: string, company: string | null) => ({ id, active: company ? co(company) : null });
  it('forgets every company cache on sign-out, on another person signing in, and on any change of company', async () => {
    const { forgetOnSessionChange } = await import('../web/src/lib/company-caches');
    const cleared: string[] = [];
    const clear = (why: string) => () => { cleared.push(why); };
    expect(forgetOnSessionChange(person('x', 'a'), null, clear('sign-out'))).toBe(true);
    expect(forgetOnSessionChange(null, person('y', 'b'), clear('sign-in as another'))).toBe(true);
    expect(forgetOnSessionChange(person('y', null), person('y', 'b'), clear('chosen automatically or invite accepted'))).toBe(true);
    expect(forgetOnSessionChange(person('y', 'b'), person('y', null), clear('left the company'))).toBe(true);
    expect(forgetOnSessionChange(person('y', 'b'), person('y', 'b'), clear('same'))).toBe(false);
    expect(cleared).toEqual(['sign-out', 'sign-in as another', 'chosen automatically or invite accepted', 'left the company']);
  });
  it('really empties the caches by default: sign-out, then another person, loads the swatches again', async () => {
    const { forgetOnSessionChange } = await import('../web/src/lib/company-caches');
    const calls: string[] = [];
    const { api } = await import('../web/src/api');
    const spy = vi.spyOn(api, 'get').mockImplementation(async (u: string) => { calls.push(u); return { palette: {} } as never; });
    const { loadSwatches } = await import('../web/src/pages/settings/looks/design-colours');
    await loadSwatches();
    const before = calls.length;
    await loadSwatches();
    expect(calls).toHaveLength(before);
    forgetOnSessionChange(person('x', 'a'), null);
    forgetOnSessionChange(null, person('y', 'a'));
    await loadSwatches();
    expect(calls).toHaveLength(before + 1);
    spy.mockRestore();
  });
  it('the session provider loads with the cache list (no import cycle)', async () => {
    const { SessionProvider } = await import('../web/src/session');
    expect(typeof SessionProvider).toBe('function');
  });
});

describe('roles in the client', () => {
  it('keeps owner, admin and editor apart', () => {
    for (const role of ['owner', 'admin', 'editor'] as const) {
      const a = co('a', { role });
      expect(meFrom({ user: { id: 'u', email: 'e', name: 'n' }, companies: [a], active: a }).role).toBe(role);
    }
    expect(meFrom({ user: { id: 'u', email: 'e', name: 'n' }, companies: [], active: null }).role).toBeNull();
    expect(isCompanyAdmin('owner')).toBe(true);
    expect(isCompanyAdmin('admin')).toBe(true);
    expect(isCompanyAdmin('editor')).toBe(false);
    expect(isCompanyAdmin(null)).toBe(false);
  });
});
