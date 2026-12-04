// Sign up: name, email and a password. The server answers the same for a new and a known email, so this page always ends on
// "check your email"; the link in it confirms the address, signs the person in and opens the create-a-company page.
import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Notice, TextField } from '@/components/kit';
import { api } from '../api';
import { fieldErrors, formProblem } from '../lib/errors';
import { useDocumentTitle } from '../hooks';
import { useAppInfo } from '../app-info';
import { useSession } from '../session';
import { AuthLayout } from '../shell/AuthLayout';
import { PasswordFields, passwordProblems } from '../shell/PasswordFields';

export function SignUp() {
  const { appName } = useAppInfo();
  useDocumentTitle('Sign up');
  const { me } = useSession();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});

  if (me) return <Navigate to="/home" replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setFields({});
    if (!name.trim()) { setFields({ name: 'Enter your name' }); return; }
    const local = passwordProblems(password, again);
    if (local.length) { setError(local[0]!); return; }
    setBusy(true);
    try {
      await api.post('/api/auth/sign-up/email', { name: name.trim(), email: email.trim(), password });
      setSentTo(email.trim());
    } catch (err) {
      setFields(fieldErrors(err));
      setError(formProblem(err, ['name', 'email', 'password']));
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <AuthLayout title="Check your email">
        <p className="text-[14px]">We sent a link to <span className="break-all font-medium">{sentTo}</span>. Open it to confirm your address; it works for one hour.</p>
        <p className="text-[13px] text-muted-foreground">Nothing there after a few minutes? Look in your spam folder. If the link has expired, sign in with your email and password and we will send a new one.</p>
        <Button asChild variant="outline"><Link to="/login">Go to sign in</Link></Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={`Sign up to ${appName}`}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <TextField label="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required error={fields.name} autoFocus />
        <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required error={fields.email} />
        <PasswordFields password={password} again={again} onPassword={setPassword} onAgain={setAgain} error={fields.password} />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" className="w-full max-sm:min-h-11" disabled={busy}>{busy && <Loader2 className="animate-spin" aria-hidden="true" />}Sign up</Button>
      </form>
      <p className="text-[13px] text-muted-foreground">Already have an account? <Link to="/login" className="font-medium text-primary underline underline-offset-4">Sign in</Link></p>
    </AuthLayout>
  );
}
