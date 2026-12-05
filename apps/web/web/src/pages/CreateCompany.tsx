// Create a company: its name and website. The person becomes its owner and works in it from now on. A new company usually waits
// for Qerr staff to approve it (the waiting page); when the platform's waitlist is off it opens at once.
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingBlock, Notice, TextField } from '@/components/kit';
import { api, setPageCompany, type CompanyInfo } from '../api';
import { useAppInfo } from '../app-info';
import { clearCompanyCaches } from '../lib/company-caches';
import { companyPath } from '../lib/company';
import { fieldErrors, formProblem } from '../lib/errors';
import { useDocumentTitle } from '../hooks';
import { useSession } from '../session';
import { AuthLayout } from '../shell/AuthLayout';

export function CreateCompany() {
  useDocumentTitle('Create a company');
  const { me, loading, refresh, signOut } = useSession();
  const app = useAppInfo();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});

  if (loading) return <div className="flex min-h-dvh items-center justify-center"><LoadingBlock /></div>;
  if (!me) return <Navigate to="/login" replace state={{ from: '/companies/new' }} />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setFields({});
    if (!name.trim()) { setFields({ name: 'Enter the company name' }); return; }
    setBusy(true);
    try {
      const { company } = await api.post<{ company: CompanyInfo }>('/api/companies', { name: name.trim(), website: website.trim() });
      // The session works in the new company now: this tab's requests name it from here on.
      setPageCompany(company.id);
      clearCompanyCaches();
      await refresh();
      app.reload();
      navigate(companyPath(company), { replace: true });
    } catch (err) {
      setFields(fieldErrors(err));
      setError(formProblem(err, ['name', 'website']));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Create a company">
      <p className="text-[13px] text-muted-foreground">
        {me.companies.length ? 'Add another company to work on. You will be its owner.' : `Tell us about the company you will use ${app.appName} for. You will be its owner and can invite your team once it is approved.`}
      </p>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <TextField label="Company name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="organization" required maxLength={100} error={fields.name} autoFocus />
        <TextField label="Website" value={website} onChange={(e) => setWebsite(e.target.value)} autoComplete="url" inputMode="url" placeholder="example.com" maxLength={300} error={fields.website} hint="Optional. It helps us approve the company sooner." />
        {error && <Notice tone="bad">{error}</Notice>}
        <Button type="submit" className="w-full max-sm:min-h-11" disabled={busy}>{busy && <Loader2 className="animate-spin" aria-hidden="true" />}Create company</Button>
      </form>
      {me.companies.length > 0
        ? <Button asChild variant="ghost"><Link to="/home">Back to my companies</Link></Button>
        : <Button variant="ghost" onClick={() => { void signOut().then(() => navigate('/login', { replace: true })); }}>Sign out</Button>}
    </AuthLayout>
  );
}
