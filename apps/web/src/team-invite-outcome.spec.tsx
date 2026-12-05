// The team page shows an invitation link only when the server returns one: an emailed invitation's link reaches only the invited
// address, never the person who made it (pages/settings/Team.tsx, InviteOutcome).
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InviteOutcome, type InviteResult } from '../web/src/pages/settings/Team';

const invite: InviteResult['invite'] = { id: 'i1', email: 'ama@example.test', role: 'editor', state: 'open', createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-08T00:00:00.000Z' };
const LINK = 'http://localhost:3000/accept-invite?token=secret-token-value';
const text = (html: string) => html.replace(/<!-- -->/g, '');

describe('what the invite dialog shows', () => {
  it('shows no link when the invitation was emailed', () => {
    const html = text(renderToString(<InviteOutcome result={{ emailed: true, emailFailed: false, invite }} />));
    expect(html).toContain('An email with the invitation was sent to ama@example.test');
    expect(html).not.toContain('Invitation link');
    expect(html).not.toContain('token=');
  });
  it('shows the link to pass on when no email was sent', () => {
    for (const r of [{ emailed: false, emailFailed: false }, { emailed: false, emailFailed: true }]) {
      const html = text(renderToString(<InviteOutcome result={{ ...r, link: LINK, invite }} />));
      expect(html).toContain('Invitation link');
      expect(html).toContain(LINK);
    }
  });
});
