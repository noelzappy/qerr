import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, ApiError, setPageCompany } from '../api';
import { fieldErrors, formProblem } from '../lib/errors';
import { useDocumentTitle } from '../hooks';
import { ROLE_LABEL } from '../lib/labels';
import { useSession } from '../session';
import { AuthLayout } from '../shell/AuthLayout';
import { PasswordFields, passwordProblems } from '../shell/PasswordFields';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingBlock, Notice, TextField } from '@/components/kit';

interface InviteInfo { email: string; role: string; companyName: string; inviterName: string | null; hasAccount: boolean }

// The link in an invitation email is /accept-invite?token=..., and /accept-invite/<token> works too. Two ways in: someone
// without an account makes one here; someone with one signs in as the invited email and accepts.
export function AcceptInvite() {
  useDocumentTitle('Accept invitation');
  const params = useParams();
  const [query] = useSearchParams();
  const token = params.token ?? query.get('token') ?? '';
  const { me, loading, refresh, signOut } = useSession();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) { setProblem('This invitation link is not complete. Open the whole link from your email, or ask for a new one.'); return; }
    api.get<InviteInfo>(`/api/invites/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch((e: unknown) => setProblem(e instanceof ApiError ? e.message : 'This invitation could not be checked. Try again in a moment.'));
  }, [token]);

  if (problem) {
    return (
      <AuthLayout title="This invitation cannot be used">
        <Notice tone="bad">{problem}</Notice>
        <Link to="/login" className="text-sm font-medium text-primary underline underline-offset-4">Go to sign in</Link>
      </AuthLayout>
    );
  }
  if (done) {
    return (
      <AuthLayout title="Your account is ready">
        <p>You can sign in now with {info?.email} and find {info?.companyName} there.</p>
        <Button asChild><Link to="/login">Sign in</Link></Button>
      </AuthLayout>
    );
  }
  if (!info || loading) return <AuthLayout title="Checking your invitation"><LoadingBlock label="Checking your invitation" /></AuthLayout>;

  const role = (ROLE_LABEL[info.role] ?? info.role).toLowerCase();
  const intro = (
    <p className="text-[13px] text-muted-foreground">
      {info.inviterName ? `${info.inviterName} invited you` : 'You are invited'} to join <span className="font-medium text-foreground">{info.companyName}</span> as {role === 'admin' ? 'an admin' : 'an editor'}: <span className="break-all font-medium text-foreground">{info.email}</span>
    </p>
  );

  // Signed in as someone else: the invitation is not theirs to accept.
  if (me && me.email.toLowerCase() !== info.email.toLowerCase()) {
    return (
      <AuthLayout title={`Join ${info.companyName}`}>
        {intro}
        <Notice tone="warn">You are signed in as {me.email}. This invitation is for {info.email}. Sign out, then sign in with that address{info.hasAccount ? '' : ' or create its account here'}.</Notice>
        <Button variant="outline" onClick={() => void signOut()}>Sign out</Button>
      </AuthLayout>
    );
  }
  if (info.hasAccount) {
    if (!me) {
      return (
        <AuthLayout title={`Join ${info.companyName}`}>
          {intro}
          <p>This email address already has an account. Sign in with it to accept; your other companies stay as they are.</p>
          <Button asChild><Link to="/login" state={{ from: `/accept-invite?token=${encodeURIComponent(token)}` }}>Sign in to accept</Link></Button>
        </AuthLayout>
      );
    }
    return <JoinAsMember token={token} info={info} intro={intro} onJoined={refresh} />;
  }
  return <NewAccountForm token={token} intro={intro} onDone={() => setDone(true)} />;
}

function JoinAsMember({ token, info, intro, onJoined }: { token: string; info: InviteInfo; intro: React.ReactNode; onJoined: () => Promise<void> }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function accept() {
    setBusy(true); setError('');
    try {
      const { companyId } = await api.post<{ companyId: string }>('/api/invites/accept', { token });
      // The session works in the company just joined: this tab's requests name it from here on.
      setPageCompany(companyId);
      await onJoined();
      navigate('/home', { replace: true });
    } catch (e) {
      setError(formProblem(e, []));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthLayout title={`Join ${info.companyName}`}>
      {intro}
      {error && <Notice tone="bad">{error}</Notice>}
      <Button className="w-full max-sm:min-h-11" disabled={busy} onClick={() => void accept()}>{busy && <Loader2 className="animate-spin" aria-hidden="true" />}Accept invitation</Button>
    </AuthLayout>
  );
}

function NewAccountForm({ token, intro, onDone }: { token: string; intro: React.ReactNode; onDone: () => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setFields({});
    const local = passwordProblems(password, again);
    if (!name.trim()) { setFields({ name: 'Enter your name' }); return; }
    if (local.length) { setError(local[0]!); return; }
    setBusy(true);
    try {
      await api.post('/api/invites/accept', { token, name: name.trim(), password });
      onDone();
    } catch (err) {
      setFields(fieldErrors(err));
      setError(formProblem(err, ['name', 'password']));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Set up your account">
      {intro}
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <TextField label="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required error={fields.name} autoFocus />
        <PasswordFields password={password} again={again} onPassword={setPassword} onAgain={setAgain} error={fields.password} />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" className="w-full max-sm:min-h-11" disabled={busy}>{busy && <Loader2 className="animate-spin" aria-hidden="true" />}Create account</Button>
      </form>
    </AuthLayout>
  );
}
