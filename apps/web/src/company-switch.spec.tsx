// Where a signed-in person lands by company, and what switching company does (web/src/lib/company.ts). Pure: no browser needed.
import { describe, expect, it, vi } from 'vitest';
import { companyPath, isCompanyAdmin, landingFor, switchCompany, CREATE_COMPANY_PATH, HOME_PATH, PICK_COMPANY_PATH, WAITING_PATH } from '../web/src/lib/company';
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

describe('switching company', () => {
  it('posts the choice, clears the company caches, reloads who the person is and lands on Home', async () => {
    const order: string[] = [];
    const post = vi.fn(async () => { order.push('post'); });
    const to = await switchCompany(co('b'), { post, clearCaches: () => { order.push('clear'); }, refresh: async () => { order.push('refresh'); } });
    expect(post).toHaveBeenCalledWith('/api/session/company', { companyId: 'b' });
    expect(order).toEqual(['post', 'clear', 'refresh']);
    expect(to).toBe(HOME_PATH);
  });
  it('opens the waiting page for a company that is not active', async () => {
    const deps = { post: async () => {}, clearCaches: () => {}, refresh: async () => {} };
    expect(await switchCompany(co('w', { status: 'waiting' }), deps)).toBe(WAITING_PATH);
    expect(companyPath(co('d', { status: 'declined' }))).toBe(WAITING_PATH);
  });
  it('keeps the old company and its caches when the server refuses', async () => {
    const clearCaches = vi.fn();
    await expect(switchCompany(co('b'), { post: async () => { throw new Error('Not found'); }, clearCaches, refresh: async () => {} })).rejects.toThrow('Not found');
    expect(clearCaches).not.toHaveBeenCalled();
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
