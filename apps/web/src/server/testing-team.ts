// Test helpers for the team and invite specs: making an invite through the API, reading the token out of its link, and a
// member's role in a company (through the company scope, never the bare client).
import type { Role } from './deps.js';
import { forCompany } from './scope.js';
import type { TestApp } from './testing.js';

export const tokenOf = (link: string): string => new URL(link).searchParams.get('token')!;

/**
 * The token of an invite just made with POST /api/team/invites: from the answer's link when no email was sent, otherwise from
 * the last email sent to that address (the answer carries no link once the email went out).
 */
export function inviteTokenOf(t: TestApp, res: { body: any }, email: string): string {
  if (res.body.link) return tokenOf(res.body.link);
  const mail = t.mailer.sent.filter((m) => m.to === email).at(-1);
  const link = mail?.text.match(/https?:\/\/\S*accept-invite\?token=[\w-]+/)?.[0];
  if (!link) throw new Error(`no invite link was sent to ${email}`);
  return tokenOf(link);
}

/** POST /api/team/invites as the holder of `cookies`; the token is null when no invite was made. */
export async function inviteAs(t: TestApp, cookies: string, email: string, role: 'admin' | 'editor' = 'editor') {
  const res = await t.api(cookies).post('/api/team/invites', { email, role });
  return { res, token: res.status === 201 ? inviteTokenOf(t, res, email) : null };
}

/** The person's role in the company, or null when they are not a member. */
export async function roleIn(t: TestApp, userId: string, companyId = t.company.id): Promise<Role | null> {
  const row = await forCompany(t.prisma, companyId).membership.findFirst({ where: { userId } });
  return (row?.role as Role | undefined) ?? null;
}

/** Every session of the person with the company each one works in. */
export const sessionsOf = (t: TestApp, userId: string) =>
  t.prisma.session.findMany({ where: { userId }, select: { id: true, activeCompanyId: true } });
