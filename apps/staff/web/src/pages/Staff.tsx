// The staff accounts: name, email, role and whether each is enabled. A staff admin makes an account an admin or a member, and disables
// or enables it (never their own; the server refuses that, and taking away the last enabled admin, as well). A member sees the list
// read-only, as on the Storage page. Every change asks in the page first and is audited on the server. Accounts are made on the server
// (create-staff), not here.
import { useCallback, useEffect, useState } from 'react';
import { listStaffAccounts, setStaffAccountEnabled, setStaffAccountRole, type Staff as Me, type StaffAccount } from '../api';
import { Confirm } from '../components/Confirm';
import { STAFF_CHANGE_LABEL, staffChanges, staffConfirmation, type Confirmation, type StaffChange } from '../staff-view';

type Pending = { confirmation: Confirmation; run: () => Promise<void> };

const DONE: Record<StaffChange, string> = { 'make-admin': 'is now a staff admin', 'make-member': 'is now a member', disable: 'is disabled and signed out', enable: 'is enabled' };

// onSelfChanged: the signed-in account's own role changed (the header and the other pages follow).
export function Staff({ me, onSelfChanged }: { me: Me; onSelfChanged: () => void }) {
  const canChange = me.role === 'admin';
  const [rows, setRows] = useState<StaffAccount[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const load = useCallback(async () => {
    try {
      setRows(await listStaffAccounts());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const ask = (row: StaffAccount, change: StaffChange) =>
    setPending({ confirmation: staffConfirmation(change, row.name, row.id === me.id), run: () => apply(row, change) });
  const apply = async (row: StaffAccount, change: StaffChange) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (change === 'make-admin' || change === 'make-member') await setStaffAccountRole(row.id, change === 'make-admin' ? 'admin' : 'member');
      else await setStaffAccountEnabled(row.id, change === 'enable');
      setNotice(`${row.name} ${DONE[change]}.`);
      if (row.id === me.id) onSelfChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      await load();
    }
  };

  return (
    <main className="page">
      <h1>Staff</h1>
      {!canChange && <p role="note" className="notice">Only a staff admin can change roles or disable accounts. You can see the staff accounts here; ask a staff admin to change one.</p>}
      {canChange && <p className="muted">The last enabled staff admin can be neither made a member nor disabled: make another account an admin first. New staff accounts are made on the server (create-staff).</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {pending && <Confirm confirmation={pending.confirmation} onCancel={() => setPending(null)} onConfirm={() => { const p = pending; setPending(null); void p.run(); }} />}

      {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="muted">No staff accounts.</p> : (
        <table className="companies">
          <thead>
            <tr><th>Name</th><th>Email</th><th>Role</th><th>Account</th>{canChange && <th>Actions</th>}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}{r.id === me.id && <span className="muted"> (you)</span>}</td>
                <td>{r.email}</td>
                <td>{r.role === 'admin' ? 'Staff admin' : 'Member'}</td>
                <td><span className={`status status-${r.disabled ? 'disabled' : 'active'}`}>{r.disabled ? 'disabled' : 'enabled'}</span></td>
                {canChange && (
                  <td className="actions">
                    {staffChanges(r, me.id).map((change) => (
                      <button key={change} type="button" className={change === 'make-admin' || change === 'enable' ? undefined : 'secondary'} disabled={busy || pending !== null} onClick={() => ask(r, change)}>
                        {STAFF_CHANGE_LABEL[change]}
                      </button>
                    ))}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
