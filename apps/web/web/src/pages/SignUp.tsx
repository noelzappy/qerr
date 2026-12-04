// Sign up: name and email. The server answers the same for a new and a known email, so this page always ends on "check your
// email"; the link in it confirms the address by choosing a password (the reset-password page), then the person signs in and
// creates a company. No password is asked here: only someone who reads the inbox may set one.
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

export function SignUp() {
  const { appName } = useAppInfo();
  useDocumentTitle('Sign up');
  const { me } = useSession();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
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
    setBusy(true);
    try {
      await api.post('/api/auth/sign-up/email', { name: name.trim(), email: email.trim() });
      setSentTo(email.trim());
    } catch (err) {
      setFields(fieldErrors(err));
      setError(formProblem(err, ['name', 'email']));
    } finally {
      setBusy(false);
    }
  }

  if (sentTo) {
    return (
      <AuthLayout title="Check your email">
        <p className="text-[14px]">We sent a link to <span className="break-all font-medium">{sentTo}</span>. Open it to confirm your address and choose your password; it works for one hour.</p>
        <p className="text-[13px] text-muted-foreground">Nothing there after a few minutes? Look in your spam folder. If the link has expired, sign up again with the same email for a new one.</p>
        <Button asChild variant="outline"><Link to="/login">Go to sign in</Link></Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={`Sign up to ${appName}`}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <TextField label="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required error={fields.name} autoFocus />
        <TextField label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required error={fields.email} />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" className="w-full max-sm:min-h-11" disabled={busy}>{busy && <Loader2 className="animate-spin" aria-hidden="true" />}Sign up</Button>
      </form>
      <p className="text-[13px] text-muted-foreground">Already have an account? <Link to="/login" className="font-medium text-primary underline underline-offset-4">Sign in</Link></p>
    </AuthLayout>
  );
}
