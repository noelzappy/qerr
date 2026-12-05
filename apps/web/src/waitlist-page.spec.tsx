// The waiting page offers the person's active companies ("Ready to use"), so someone whose other company was approved can open it.
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { CompanyInfo, Me } from '../web/src/api';

const state = vi.hoisted(() => ({ me: null as unknown }));
vi.mock('../web/src/session', () => ({ useSession: () => ({ me: state.me, loading: false, refresh: async () => {}, signOut: async () => {} }) }));
vi.mock('../web/src/shell/useCompanySwitch', () => ({ useCompanySwitch: () => ({ choose: async () => {}, busyId: null }) }));
vi.mock('../web/src/shell/CompanySwitcher', () => ({ CompanySwitcher: () => null }));
const { Waitlist } = await import('../web/src/pages/Waitlist');

const co = (id: string, name: string, status: CompanyInfo['status']): CompanyInfo => ({ id, name, slug: id, role: 'owner', status });
const page = (companies: CompanyInfo[], active: CompanyInfo) => {
  state.me = { id: 'u', email: 'u@example.test', name: 'U', role: 'owner', companies, active } satisfies Me;
  return renderToString(<MemoryRouter><Waitlist /></MemoryRouter>);
};

describe('the waiting page', () => {
  it('offers to open each company the person has that is ready to use', () => {
    const waiting = co('w', 'Waiting Co', 'waiting');
    const html = page([waiting, co('a', 'Approved Co', 'active'), co('d', 'Declined Co', 'declined')], waiting);
    expect(html).toContain('Ready to use');
    const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, '').replace(/<!-- -->/g, '').trim());
    expect(buttons.filter((b) => b.startsWith('Open '))).toEqual(['Open Approved Co']);
  });
  it('offers nothing to open when no other company is active', () => {
    const waiting = co('w', 'Waiting Co', 'waiting');
    const html = page([waiting, co('d', 'Declined Co', 'declined')], waiting);
    expect(html).toContain('Waiting Co');
    expect(html).not.toContain('Ready to use');
  });
});
