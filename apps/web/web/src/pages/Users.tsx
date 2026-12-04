import { useEffect, useState, type FormEvent } from 'react';
import { UserPlus } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '../api';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { SegmentedField } from '@/components/kit/segmented-field';
import { BusyButton, ConfirmAction, CopyBox, DataList, EmptyBlock, ErrorBlock, FormPanel, MoreMenu, Notice, RowsSkeleton, TextField, ToneBadge, type Column } from '@/components/kit';
import { useLoad, useDocumentTitle } from '../hooks';
import { fieldErrors, formProblem } from '../lib/errors';
import { formatDate } from '../lib/format';
import { ROLE_LABEL } from '../lib/labels';
import { confirmDiscard, useUnsavedGuard } from '@/hooks/use-unsaved-guard';
import { useSession } from '../session';
import { Section, SettingsPage } from './settings/section';

interface UserRow { id: string; email: string; name: string; role: 'owner' | 'admin' | 'editor'; disabled: boolean; createdAt: string }
interface InviteRow { id: string; email: string; role: 'admin' | 'editor'; state: 'open' | 'accepted' | 'revoked' | 'expired'; expiresAt: string; createdAt: string }
interface InviteResult { link: string; emailed: boolean; emailFailed: boolean; invite: InviteRow }

const ROLE_OPTIONS = [{ value: 'editor', label: 'Editor' }, { value: 'admin', label: 'Admin' }];
const sm = 'max-sm:min-h-11';
// One bordered container; the list's rows are separated by hairlines.
const LIST = 'overflow-hidden rounded-lg border';

export function Users() {
  useDocumentTitle('Team');
  const { me } = useSession();
  const users = useLoad(() => api.get<{ users: UserRow[] }>('/api/users').then((r) => r.users), []);
  const invites = useLoad(() => api.get<{ invites: InviteRow[] }>('/api/users/invites').then((r) => r.invites.filter((i) => i.state === 'open' || i.state === 'expired')), []);

  // /settings/team?invite=1 opens the invitation dialog (the search box uses it).
  const [params, setParams] = useSearchParams();
  const [inviting, setInviting] = useState(params.get('invite') === '1');
  useEffect(() => {
    if (params.get('invite') === '1') { setInviting(true); setParams({}, { replace: true }); }
  }, [params, setParams]);
  const [roleFor, setRoleFor] = useState<UserRow | null>(null);
  const [revokeFor, setRevokeFor] = useState<InviteRow | null>(null);

  const userColumns: Column<UserRow>[] = [
    { key: 'who', header: 'Person', primary: true, cell: (u) => <><span>{u.name || u.email}</span><span className="block text-[13px] font-normal text-muted-foreground [overflow-wrap:anywhere]">{u.email}</span></> },
    { key: 'role', header: 'Role', cell: (u) => ROLE_LABEL[u.role] },
    { key: 'status', header: 'Status', cell: (u) => (u.disabled ? <ToneBadge tone="bad" dot>Disabled</ToneBadge> : <ToneBadge tone="good" dot>Active</ToneBadge>) },
    { key: 'joined', header: 'Joined', cell: (u) => formatDate(u.createdAt) },
    {
      key: 'actions', header: 'Actions', actions: true,
      // An owner's role is not changed here; a person's account (password, sign-in) is their own, not the company's.
      cell: (u) => (u.role === 'owner' || u.id === me?.id ? null : (
        <MoreMenu label={`Actions for ${u.name || u.email}`} items={[
          { label: 'Change role', onSelect: () => setRoleFor(u) },
        ]} />
      )),
    },
  ];
  const inviteColumns: Column<InviteRow>[] = [
    { key: 'email', header: 'Email', primary: true, cell: (i) => <span className="[overflow-wrap:anywhere]">{i.email}</span> },
    { key: 'role', header: 'Role', cell: (i) => ROLE_LABEL[i.role] },
    { key: 'state', header: 'State', cell: (i) => (i.state === 'expired' ? <ToneBadge tone="warn" dot>Expired</ToneBadge> : <ToneBadge tone="quiet" dot>Waiting</ToneBadge>) },
    { key: 'expires', header: 'Expires', cell: (i) => formatDate(i.expiresAt) },
    { key: 'actions', header: 'Actions', actions: true, cell: (i) => <MoreMenu label={`Actions for ${i.email}`} items={[{ label: i.state === 'open' ? 'Withdraw invitation' : 'Remove invitation', tone: 'danger', onSelect: () => setRevokeFor(i) }]} /> },
  ];

  return (
    <>
      <SettingsPage title="Team" description="Everyone who can sign in. People join by invitation only."
        actions={<Button className={sm} onClick={() => setInviting(true)}><UserPlus aria-hidden="true" />Invite someone</Button>}>
        <Section title="People">
          <div className={LIST}>
            {users.loading && !users.data ? <RowsSkeleton rows={4} />
              : users.error ? <ErrorBlock message={users.error} onRetry={() => void users.reload()} />
              : users.data && users.data.length === 0 ? <EmptyBlock title="No one yet">Invite the first person to get started.</EmptyBlock>
              : users.data && <DataList caption="People who can sign in" columns={userColumns} rows={users.data} rowKey={(u) => u.id} />}
          </div>
        </Section>

        <Section title="Invitations not yet used" description="A link works for seven days. Withdraw one to stop it being used.">
          <div className={LIST}>
            {invites.loading && !invites.data ? <RowsSkeleton rows={2} />
              : invites.error ? <ErrorBlock message={invites.error} onRetry={() => void invites.reload()} />
              : invites.data && invites.data.length === 0 ? <EmptyBlock title="No open invitations">Invitations appear here until the person sets a password.</EmptyBlock>
              : invites.data && <DataList caption="Invitations not yet used" columns={inviteColumns} rows={invites.data} rowKey={(i) => i.id} />}
          </div>
        </Section>
      </SettingsPage>

      <InviteDialog open={inviting} onClose={() => setInviting(false)} onDone={() => void invites.reload()} />

      {roleFor && <RoleDialog key={roleFor.id} user={roleFor} onClose={() => setRoleFor(null)} onDone={(u) => { setRoleFor(null); toast.success(`${u.email} is now ${ROLE_LABEL[u.role].toLowerCase()}`); void users.reload(); }} />}

      <ConfirmAction
        open={!!revokeFor}
        title={revokeFor?.state === 'open' ? 'Withdraw this invitation?' : 'Remove this invitation?'}
        message={<>The link sent to {revokeFor?.email} will stop working. You can invite them again at any time.</>}
        confirmLabel={revokeFor?.state === 'open' ? 'Withdraw invitation' : 'Remove invitation'}
        danger
        onCancel={() => setRevokeFor(null)}
        onConfirm={async () => {
          const i = revokeFor!;
          await api.delete(`/api/users/invites/${i.id}`);
          setRevokeFor(null);
          toast.success(`Invitation for ${i.email} withdrawn`);
          void invites.reload();
        }}
      />

    </>
  );
}

// What happened to the email, in words. emailFailed means mail is set up but the send failed; neither means mail is not set up.
function MailOutcome({ emailed, emailFailed, to }: { emailed: boolean; emailFailed: boolean; to: string }) {
  if (emailed) return <Notice tone="good">An email with this link was sent to {to}. You can also pass the link on yourself.</Notice>;
  if (emailFailed) return <Notice tone="warn" title="Email not sent.">The email to {to} could not be sent. Copy the link below and send it to them yourself.</Notice>;
  return <Notice tone="info" title="No email is set up.">Nothing was sent. Copy the link below and send it to {to} yourself.</Notice>;
}

function InviteDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'editor' | 'admin'>('editor');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [result, setResult] = useState<InviteResult | null>(null);

  const close = () => { setEmail(''); setRole('editor'); setError(''); setFields({}); setResult(null); onClose(); };
  const dirty = open && !result && email.trim() !== '';
  useUnsavedGuard(dirty);
  const requestClose = () => confirmDiscard(dirty && !busy, close);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(''); setFields({});
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setFields({ email: 'Enter a full email address, such as name@example.com' }); return; }
    setBusy(true);
    try {
      setResult(await api.post<InviteResult>('/api/users/invites', { email: email.trim(), role }));
      onDone();
    } catch (err) {
      setFields(fieldErrors(err));
      setError(formProblem(err, ['email', 'role']));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormPanel
      open={open}
      variant="dialog"
      size="sm"
      onClose={requestClose}
      title={result ? 'Invitation made' : 'Invite someone'}
      description={result ? undefined : 'The link works for seven days and only once.'}
      busy={busy}
      footer={result
        ? <Button className={sm} onClick={close}>Done</Button>
        : <><Button variant="outline" className={sm} onClick={requestClose} disabled={busy}>Cancel</Button><BusyButton type="submit" form="invite-form" loading={busy}>Make invitation</BusyButton></>}
    >
      {result ? (
        <div className="flex flex-col gap-4">
          <MailOutcome emailed={result.emailed} emailFailed={result.emailFailed} to={result.invite.email} />
          <div className="flex flex-col gap-1.5">
            <Label>Invitation link</Label>
            <CopyBox value={result.link} label="Invitation link" />
            <p className="text-[13px] text-muted-foreground">Shown once. If you lose it, withdraw the invitation and make a new one. An older open invitation for this email was withdrawn.</p>
          </div>
        </div>
      ) : (
        <form id="invite-form" className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fields.email} required autoComplete="off" autoFocus />
          <SegmentedField label="Role" value={role} onValueChange={(v) => setRole(v as 'editor' | 'admin')} options={ROLE_OPTIONS} error={fields.role}
            hintMode="inline" hint={role === 'admin' ? 'Admins also manage users, Buffer accounts, routing, AI settings and the audit log.' : 'Editors work on facts, pictures and batches.'} />
          {error && <Notice tone="bad">{error}</Notice>}
        </form>
      )}
    </FormPanel>
  );
}

function RoleDialog({ user, onClose, onDone }: { user: UserRow; onClose: () => void; onDone: (u: UserRow) => void }) {
  const [role, setRole] = useState<'editor' | 'admin'>(user.role === 'editor' ? 'editor' : 'admin');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useUnsavedGuard(role !== user.role);
  const requestClose = () => confirmDiscard(role !== user.role && !busy, onClose);
  async function save() {
    setBusy(true); setError('');
    try {
      const r = await api.patch<{ user: UserRow }>(`/api/users/${user.id}/role`, { role });
      onDone(r.user);
    } catch (e) {
      setError(formProblem(e, []));
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormPanel open variant="dialog" size="sm" title="Change role" description={user.email} onClose={requestClose} busy={busy}
      footer={<><Button variant="outline" className={sm} onClick={requestClose} disabled={busy}>Cancel</Button><BusyButton loading={busy} disabled={role === user.role} onClick={() => void save()}>Save role</BusyButton></>}>
      <div className="flex flex-col gap-4">
        <SegmentedField label="Role" value={role} onValueChange={(v) => setRole(v as 'editor' | 'admin')} options={ROLE_OPTIONS}
          hintMode="inline" hint={role === 'admin' ? 'Admins also manage users, Buffer accounts, routing, AI settings and the audit log.' : 'Editors work on facts, pictures and batches.'} />
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
    </FormPanel>
  );
}
