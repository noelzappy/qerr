import { useEffect, useState, type FormEvent } from 'react';
import { UserPlus } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { api, setPageCompany, type CompanyRole } from '../../api';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { SegmentedField } from '@/components/kit/segmented-field';
import { BusyButton, CheckField, ConfirmAction, CopyBox, DataList, EmptyBlock, ErrorBlock, FormPanel, MoreMenu, Notice, RowsSkeleton, TextField, ToneBadge, type Column, type MoreMenuItem } from '@/components/kit';
import { useLoad, useDocumentTitle } from '../../hooks';
import { fieldErrors, formProblem } from '../../lib/errors';
import { formatDate } from '../../lib/format';
import { ROLE_LABEL } from '../../lib/labels';
import { isCompanyAdmin } from '../../lib/company';
import { confirmDiscard, useUnsavedGuard } from '@/hooks/use-unsaved-guard';
import { useSession } from '../../session';
import { Section, SettingsPage } from './section';

interface MemberRow { id: string; email: string; name: string; role: CompanyRole; joined: string }
interface InviteRow { id: string; email: string; role: 'admin' | 'editor'; state: 'open' | 'accepted' | 'revoked' | 'expired'; expiresAt: string; createdAt: string }
// `link` comes only when no email was sent (mail not set up, or the send failed): an emailed invitation's link reaches only the
// invited address, so the inviter never holds it.
export interface InviteResult { link?: string | null; emailed: boolean; emailFailed: boolean; invite: InviteRow }
interface ResetResult { link: string; expiresAt: string; emailed: boolean; emailFailed: boolean }

const ROLE_HINT: Record<CompanyRole, string> = {
  owner: 'Owners run the company: they also grant and remove admin and owner. A company always keeps at least one owner.',
  admin: 'Admins also manage the team (editors), Buffer accounts, routing, AI settings and the audit log.',
  editor: 'Editors work on facts, pictures and batches.',
};
// What the viewer may give: an owner any role, an admin editor only (the server checks the same).
const grantable = (viewer: CompanyRole | null): CompanyRole[] => (viewer === 'owner' ? ['editor', 'admin', 'owner'] : ['editor']);
const options = (roles: CompanyRole[]) => roles.map((r) => ({ value: r, label: ROLE_LABEL[r]! }));

const sm = 'max-sm:min-h-11';
// One bordered container; the list's rows are separated by hairlines.
const LIST = 'overflow-hidden rounded-lg border';

export function Team() {
  useDocumentTitle('Team');
  const { me, refresh } = useSession();
  const navigate = useNavigate();
  const viewer = me?.role ?? null;
  const members = useLoad(() => api.get<{ members: MemberRow[] }>('/api/team').then((r) => r.members), []);
  const invites = useLoad(() => api.get<{ invites: InviteRow[] }>('/api/team/invites').then((r) => r.invites.filter((i) => i.state === 'open' || i.state === 'expired')), []);

  // /settings/team?invite=1 opens the invitation dialog (the search box uses it).
  const [params, setParams] = useSearchParams();
  const [inviting, setInviting] = useState(params.get('invite') === '1');
  useEffect(() => {
    if (params.get('invite') === '1') { setInviting(true); setParams({}, { replace: true }); }
  }, [params, setParams]);
  const [roleFor, setRoleFor] = useState<MemberRow | null>(null);
  const [removeFor, setRemoveFor] = useState<MemberRow | null>(null);
  const [resetFor, setResetFor] = useState<MemberRow | null>(null);
  const [revokeFor, setRevokeFor] = useState<InviteRow | null>(null);
  const leaving = !!removeFor && removeFor.id === me?.id;

  // The actions the viewer has on one row; the server enforces each rule again.
  function actionsFor(m: MemberRow): MoreMenuItem[] {
    if (m.id === me?.id) return [{ label: 'Leave company', tone: 'danger', onSelect: () => setRemoveFor(m) }];
    const items: MoreMenuItem[] = [];
    const mayManage = viewer === 'owner' || (viewer === 'admin' && m.role === 'editor');
    if (viewer === 'owner') items.push({ label: 'Change role', onSelect: () => setRoleFor(m) });
    if (mayManage && m.role !== 'owner') items.push({ label: 'Make password reset link', onSelect: () => setResetFor(m) });
    if (mayManage) items.push({ label: 'Remove from company', tone: 'danger', onSelect: () => setRemoveFor(m) });
    return items;
  }

  const memberColumns: Column<MemberRow>[] = [
    { key: 'who', header: 'Person', primary: true, cell: (m) => <><span>{m.name || m.email}{m.id === me?.id ? ' (you)' : ''}</span><span className="block text-[13px] font-normal text-muted-foreground [overflow-wrap:anywhere]">{m.email}</span></> },
    { key: 'role', header: 'Role', cell: (m) => (m.role === 'owner' ? <ToneBadge tone="good" dot>{ROLE_LABEL[m.role]}</ToneBadge> : ROLE_LABEL[m.role]) },
    { key: 'joined', header: 'Joined', cell: (m) => formatDate(m.joined) },
    {
      key: 'actions', header: 'Actions', actions: true,
      cell: (m) => {
        const items = actionsFor(m);
        return items.length ? <MoreMenu label={`Actions for ${m.name || m.email}`} items={items} /> : null;
      },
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
      <SettingsPage title="Team" description={`The people of ${me?.active?.name ?? 'this company'} and their roles. People join by invitation.`}
        actions={isCompanyAdmin(viewer) ? <Button className={sm} onClick={() => setInviting(true)}><UserPlus aria-hidden="true" />Invite someone</Button> : undefined}>
        <Section title="People">
          <div className={LIST}>
            {members.loading && !members.data ? <RowsSkeleton rows={4} />
              : members.error ? <ErrorBlock message={members.error} onRetry={() => void members.reload()} />
              : members.data && members.data.length === 0 ? <EmptyBlock title="No one yet">Invite the first person to get started.</EmptyBlock>
              : members.data && <DataList caption="People in this company" columns={memberColumns} rows={members.data} rowKey={(m) => m.id} />}
          </div>
          {viewer === 'owner' && <p className="mt-2 text-[13px] text-muted-foreground">To hand over the company, make someone else an owner; they can then change your role, or you can leave.</p>}
        </Section>

        <Section title="Invitations not yet used" description="A link works for seven days. Withdraw one to stop it being used.">
          <div className={LIST}>
            {invites.loading && !invites.data ? <RowsSkeleton rows={2} />
              : invites.error ? <ErrorBlock message={invites.error} onRetry={() => void invites.reload()} />
              : invites.data && invites.data.length === 0 ? <EmptyBlock title="No open invitations">Invitations appear here until the person accepts.</EmptyBlock>
              : invites.data && <DataList caption="Invitations not yet used" columns={inviteColumns} rows={invites.data} rowKey={(i) => i.id} />}
          </div>
        </Section>
      </SettingsPage>

      <InviteDialog open={inviting} roles={grantable(viewer).filter((r): r is 'admin' | 'editor' => r !== 'owner')} onClose={() => setInviting(false)} onDone={() => void invites.reload()} />

      {roleFor && <RoleDialog key={roleFor.id} member={roleFor} roles={grantable(viewer)} onClose={() => setRoleFor(null)} onDone={(m) => { setRoleFor(null); toast.success(`${m.email} is now ${ROLE_LABEL[m.role]!.toLowerCase()}`); void members.reload(); }} />}

      {resetFor && <ResetDialog key={resetFor.id} member={resetFor} onClose={() => setResetFor(null)} />}

      <ConfirmAction
        open={!!removeFor}
        title={leaving ? 'Leave this company?' : 'Remove this person?'}
        message={leaving
          ? <>You will no longer see {me?.active?.name ?? 'this company'}. Your account and your other companies stay as they are. To come back, you need a new invitation.</>
          : <>{removeFor?.email} will no longer see this company. Their account and any other companies they belong to stay as they are.</>}
        confirmLabel={leaving ? 'Leave company' : 'Remove'}
        danger
        onCancel={() => setRemoveFor(null)}
        onConfirm={async () => {
          const m = removeFor!;
          await api.delete(`/api/team/members/${m.id}`);
          setRemoveFor(null);
          if (leaving) {
            toast.success('You left the company');
            // The session works in no company now: this tab's requests stop naming the one just left.
            setPageCompany(null);
            await refresh();
            navigate('/home', { replace: true });
            return;
          }
          toast.success(`${m.email} was removed`);
          void members.reload();
        }}
      />

      <ConfirmAction
        open={!!revokeFor}
        title={revokeFor?.state === 'open' ? 'Withdraw this invitation?' : 'Remove this invitation?'}
        message={<>The link sent to {revokeFor?.email} will stop working. You can invite them again at any time.</>}
        confirmLabel={revokeFor?.state === 'open' ? 'Withdraw invitation' : 'Remove invitation'}
        danger
        onCancel={() => setRevokeFor(null)}
        onConfirm={async () => {
          const i = revokeFor!;
          await api.delete(`/api/team/invites/${i.id}`);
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
  return <Notice tone="info" title="Not emailed.">Copy the link below and send it to {to} yourself.</Notice>;
}

// What became of an invitation: emailed (no link here), or a link to pass on yourself when no email was sent.
export function InviteOutcome({ result }: { result: InviteResult }) {
  const to = result.invite.email;
  if (!result.link) {
    return (
      <div className="flex flex-col gap-4">
        <Notice tone="good">An email with the invitation was sent to {to}. The link in it works for seven days.</Notice>
        <p className="text-[13px] text-muted-foreground">If it does not arrive, withdraw the invitation and make a new one. An older open invitation for this email was withdrawn.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <MailOutcome emailed={result.emailed} emailFailed={result.emailFailed} to={to} />
      <div className="flex flex-col gap-1.5">
        <Label>Invitation link</Label>
        <CopyBox value={result.link} label="Invitation link" />
        <p className="text-[13px] text-muted-foreground">Shown once. If you lose it, withdraw the invitation and make a new one. An older open invitation for this email was withdrawn.</p>
      </div>
    </div>
  );
}

function InviteDialog({ open, roles, onClose, onDone }: { open: boolean; roles: Array<'admin' | 'editor'>; onClose: () => void; onDone: () => void }) {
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
      setResult(await api.post<InviteResult>('/api/team/invites', { email: email.trim(), role }));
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
      description={result ? undefined : 'The link works for seven days and only once. Someone who already has an account signs in to accept.'}
      busy={busy}
      footer={result
        ? <Button className={sm} onClick={close}>Done</Button>
        : <><Button variant="outline" className={sm} onClick={requestClose} disabled={busy}>Cancel</Button><BusyButton type="submit" form="invite-form" loading={busy}>Make invitation</BusyButton></>}
    >
      {result ? (
        <InviteOutcome result={result} />
      ) : (
        <form id="invite-form" className="flex flex-col gap-4" onSubmit={(e) => void submit(e)} noValidate>
          <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fields.email} required autoComplete="off" autoFocus />
          {roles.length > 1
            ? <SegmentedField label="Role" value={role} onValueChange={(v) => setRole(v as 'editor' | 'admin')} options={options(roles)} error={fields.role} hintMode="inline" hint={ROLE_HINT[role]} />
            : <p className="text-[13px] text-muted-foreground">They join as an editor. {ROLE_HINT.editor} Only an owner can invite an admin.</p>}
          {error && <Notice tone="bad">{error}</Notice>}
        </form>
      )}
    </FormPanel>
  );
}

function RoleDialog({ member, roles, onClose, onDone }: { member: MemberRow; roles: CompanyRole[]; onClose: () => void; onDone: (m: MemberRow) => void }) {
  const [role, setRole] = useState<CompanyRole>(member.role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useUnsavedGuard(role !== member.role);
  const requestClose = () => confirmDiscard(role !== member.role && !busy, onClose);
  async function save() {
    setBusy(true); setError('');
    try {
      const r = await api.patch<{ member: MemberRow }>(`/api/team/members/${member.id}`, { role });
      onDone(r.member);
    } catch (e) {
      setError(formProblem(e, []));
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormPanel open variant="dialog" size="sm" title="Change role" description={member.email} onClose={requestClose} busy={busy}
      footer={<><Button variant="outline" className={sm} onClick={requestClose} disabled={busy}>Cancel</Button><BusyButton loading={busy} disabled={role === member.role} onClick={() => void save()}>Save role</BusyButton></>}>
      <div className="flex flex-col gap-4">
        <SegmentedField label="Role" value={role} onValueChange={(v) => setRole(v as CompanyRole)} options={options(roles)} hintMode="inline" hint={ROLE_HINT[role]} />
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
    </FormPanel>
  );
}

function ResetDialog({ member, onClose }: { member: MemberRow; onClose: () => void }) {
  const [send, setSend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ResetResult | null>(null);
  async function make() {
    setBusy(true); setError('');
    try {
      setResult(await api.post<ResetResult>(`/api/team/members/${member.id}/reset-link`, { send }));
    } catch (e) {
      setError(formProblem(e, []));
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormPanel open variant="dialog" size="sm" title={result ? 'Reset link made' : 'Make a password reset link'} description={member.email} onClose={onClose} busy={busy}
      footer={result
        ? <Button className={sm} onClick={onClose}>Done</Button>
        : <><Button variant="outline" className={sm} onClick={onClose} disabled={busy}>Cancel</Button><BusyButton loading={busy} onClick={() => void make()}>Make link</BusyButton></>}>
      {result ? (
        <div className="flex flex-col gap-4">
          <MailOutcome emailed={result.emailed} emailFailed={result.emailFailed} to={member.email} />
          <div className="flex flex-col gap-1.5">
            <Label>Reset link</Label>
            <CopyBox value={result.link} label="Reset link" />
            <p className="text-[13px] text-muted-foreground">Works once, until {formatDate(result.expiresAt)}. Setting a new password signs them out everywhere.</p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-[13px] text-muted-foreground">For someone who cannot reset their own password. Only for a person who belongs to no other company.</p>
          <CheckField label="Also email the link to them" checked={send} onCheckedChange={setSend} />
          {error && <Notice tone="bad">{error}</Notice>}
        </div>
      )}
    </FormPanel>
  );
}
