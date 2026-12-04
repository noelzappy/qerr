// The companies: the waiting ones first (approve or decline), then every company (disable or re-enable), and the waitlist switch.
// Staff see only what the owner entered at sign-up. Every change asks for confirmation first and is audited on the server.
import { useCallback, useEffect, useState } from 'react';
import { changeCompany, getWaitlist, listCompanies, setWaitlist, type ActionResult, type CompanyAction, type CompanyItem } from '../api';

const ACTIONS: Record<CompanyItem['status'], CompanyAction[]> = {
  waiting: ['approve', 'decline'],
  active: ['disable'],
  disabled: ['enable'],
  declined: [],
};

const LABEL: Record<CompanyAction, string> = { approve: 'Approve', decline: 'Decline', disable: 'Disable', enable: 'Re-enable' };

const CONFIRM: Record<CompanyAction, (name: string) => string> = {
  approve: (n) => `Approve ${n}? Its owners are emailed and the company can start at once.`,
  decline: (n) => `Decline ${n}? Its owners are emailed. This cannot be undone here.`,
  disable: (n) => `Disable ${n}? Its people can no longer use it and its jobs stop. Posts already in Buffer stay there.`,
  enable: (n) => `Re-enable ${n}? Its people can use it again.`,
};

const DONE: Record<CompanyAction, string> = { approve: 'approved', decline: 'declined', disable: 'disabled', enable: 're-enabled' };

function resultText(name: string, action: CompanyAction, r: ActionResult): string {
  const head = `${name} is ${DONE[action]}.`;
  if (action !== 'approve' && action !== 'decline') return head;
  if (r.mailOff) return `${head} Mail is not set up on this deployment, so the owner was not emailed: tell them yourself.`;
  if (r.notEmailed > 0) return `${head} ${r.notEmailed} owner${r.notEmailed === 1 ? '' : 's'} could not be emailed: tell them yourself.`;
  return `${head} Emailed ${r.emailed} owner${r.emailed === 1 ? '' : 's'}.`;
}

const date = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

// Only http(s) websites become links; the server normalises them at sign-up, this keeps any other scheme as text.
const safeHref = (url: string) => (/^https?:\/\//i.test(url) ? url : undefined);

export function Companies() {
  const [waiting, setWaiting] = useState<CompanyItem[] | null>(null);
  const [all, setAll] = useState<CompanyItem[] | null>(null);
  const [waitlistOn, setWaitlistOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [w, a, on] = await Promise.all([listCompanies('waiting'), listCompanies(), getWaitlist()]);
      setWaiting(w);
      setAll(a);
      setWaitlistOn(on);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const act = async (company: CompanyItem, action: CompanyAction) => {
    if (!window.confirm(CONFIRM[action](company.name))) return;
    setBusy(company.id);
    setError(null);
    setNotice(null);
    try {
      const r = await changeCompany(company.id, action);
      setNotice(resultText(company.name, action, r));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      await load();
    }
  };

  const toggleWaitlist = async () => {
    if (waitlistOn === null) return;
    const next = !waitlistOn;
    const question = next
      ? 'Turn the waitlist on? New companies will wait until staff approve them.'
      : 'Turn the waitlist off? New companies will start active at once, without review.';
    if (!window.confirm(question)) return;
    setBusy('waitlist');
    setError(null);
    try {
      setWaitlistOn(await setWaitlist(next));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const table = (rows: CompanyItem[]) => (
    <table className="companies">
      <thead>
        <tr><th>Company</th><th>Website</th><th>Owner</th><th>Signed up</th><th>Status</th><th>Actions</th></tr>
      </thead>
      <tbody>
        {rows.map((c) => (
          <tr key={c.id}>
            <td>{c.name}</td>
            <td>
              {!c.website ? <span className="muted">none</span>
                : safeHref(c.website) ? <a href={safeHref(c.website)} target="_blank" rel="noopener noreferrer nofollow">{c.website}</a>
                : c.website}
            </td>
            <td>{c.owner ? <>{c.owner.name}<br /><span className="muted">{c.owner.email}</span></> : <span className="muted">no owner</span>}</td>
            <td>{date(c.createdAt)}</td>
            <td><span className={`status status-${c.status}`}>{c.status}</span></td>
            <td className="actions">
              {ACTIONS[c.status].map((a) => (
                <button key={a} type="button" className={a === 'approve' || a === 'enable' ? undefined : 'secondary'} disabled={busy !== null} onClick={() => void act(c, a)}>
                  {LABEL[a]}
                </button>
              ))}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <main className="page">
      <h1>Companies</h1>
      {notice && <p role="status" className="notice">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}

      <section>
        <h2>Waiting for approval</h2>
        {waiting === null ? <p className="muted">Loading…</p> : waiting.length === 0 ? <p className="muted">Nobody is waiting.</p> : table(waiting)}
      </section>

      <section>
        <h2>All companies</h2>
        {all === null ? <p className="muted">Loading…</p> : all.length === 0 ? <p className="muted">No companies yet.</p> : table(all)}
      </section>

      <section>
        <h2>Waitlist</h2>
        {waitlistOn === null ? <p className="muted">Loading…</p> : (
          <p className="row">
            <span>{waitlistOn ? 'On: new companies wait until staff approve them.' : 'Off: new companies start active at once.'}</span>
            <button type="button" className="secondary" disabled={busy !== null} onClick={() => void toggleWaitlist()}>
              {waitlistOn ? 'Turn off' : 'Turn on'}
            </button>
          </p>
        )}
      </section>
    </main>
  );
}
