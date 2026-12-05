// The companies: the waiting ones first (approve or decline), then every company (disable or re-enable), and the waitlist switch.
// Staff see only what the owner entered at sign-up. Every change asks for confirmation first, in the page, and is audited on the
// server. A waiting company is listed once, in the waiting table.
import { useCallback, useEffect, useRef, useState } from 'react';
import { changeCompany, getWaitlist, listCompanies, setWaitlist, type ActionResult, type CompanyAction, type CompanyItem } from '../api';
import { companyConfirmation, otherCompanies, waitlistConfirmation, type Confirmation } from '../companies-view';

// What is waiting for a yes: a change to a company, or the waitlist switch.
type Pending = { confirmation: Confirmation; run: () => Promise<void> };

// The in-page confirmation: the question, a button that does it and one that does not. Focus starts on "Cancel".
function Confirm({ pending, onCancel, onConfirm }: { pending: Pending; onCancel: () => void; onConfirm: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, [pending]);
  return (
    <div className="confirm" role="alertdialog" aria-labelledby="confirm-question" onKeyDown={(e) => { if (e.key === 'Escape') onCancel(); }}>
      <p id="confirm-question">{pending.confirmation.question}</p>
      <div className="row">
        <button type="button" className={pending.confirmation.danger ? 'danger' : undefined} onClick={onConfirm}>{pending.confirmation.confirmLabel}</button>
        <button type="button" ref={cancel} className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

const ACTIONS: Record<CompanyItem['status'], CompanyAction[]> = {
  waiting: ['approve', 'decline'],
  active: ['disable'],
  disabled: ['enable'],
  declined: [],
};

const LABEL: Record<CompanyAction, string> = { approve: 'Approve', decline: 'Decline', disable: 'Disable', enable: 'Re-enable' };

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
  const [pending, setPending] = useState<Pending | null>(null);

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

  const act = (company: CompanyItem, action: CompanyAction) => setPending({ confirmation: companyConfirmation(action, company.name), run: () => doAct(company, action) });
  const doAct = async (company: CompanyItem, action: CompanyAction) => {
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

  const toggleWaitlist = () => {
    if (waitlistOn === null) return;
    const next = !waitlistOn;
    setPending({ confirmation: waitlistConfirmation(next), run: () => doToggle(next) });
  };
  const doToggle = async (next: boolean) => {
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
                <button key={a} type="button" className={a === 'approve' || a === 'enable' ? undefined : 'secondary'} disabled={busy !== null || pending !== null} onClick={() => act(c, a)}>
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
      {pending && <Confirm pending={pending} onCancel={() => setPending(null)} onConfirm={() => { const p = pending; setPending(null); void p.run(); }} />}

      <section>
        <h2>Waiting for approval</h2>
        {waiting === null ? <p className="muted">Loading…</p> : waiting.length === 0 ? <p className="muted">Nobody is waiting.</p> : table(waiting)}
      </section>

      <section>
        <h2>All other companies</h2>
        {all === null ? <p className="muted">Loading…</p> : otherCompanies(all).length === 0 ? <p className="muted">No other companies yet.</p> : table(otherCompanies(all))}
      </section>

      <section>
        <h2>Waitlist</h2>
        {waitlistOn === null ? <p className="muted">Loading…</p> : (
          <p className="row">
            <span>{waitlistOn ? 'On: new companies wait until staff approve them.' : 'Off: new companies start active at once.'}</span>
            <button type="button" className="secondary" disabled={busy !== null || pending !== null} onClick={toggleWaitlist}>
              {waitlistOn ? 'Turn off' : 'Turn on'}
            </button>
          </p>
        )}
      </section>
    </main>
  );
}
