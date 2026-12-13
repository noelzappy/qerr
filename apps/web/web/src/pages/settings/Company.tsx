// Settings, Company: the company's name and website, for owners and admins (the route sits in the admin settings shell). The
// address of the company, its slug, is fixed and not shown here. After a save the session is read again, so the name in the
// company switcher and the header changes at once.
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { api } from '../../api';
import { BusyButton, ErrorBlock, Notice, RowsSkeleton, TextField } from '@/components/kit';
import { useDocumentTitle, useLoad } from '../../hooks';
import { fieldErrors, formProblem } from '../../lib/errors';
import { useUnsavedGuard } from '@/hooks/use-unsaved-guard';
import { useSession } from '../../session';
import { Section, SettingsPage } from './section';

interface CompanyDetails { id: string; name: string; slug: string; website: string | null }

export function CompanyPage() {
  useDocumentTitle('Company');
  const company = useLoad(() => api.get<{ company: CompanyDetails }>('/api/companies/current').then((r) => r.company), []);
  return (
    <SettingsPage title="Company" description="The company's name and website, as your team and Qerr staff see them.">
      <Section title="Details" description="Owners and admins can change these. The company's short name in its address stays as it was.">
        {company.error ? <ErrorBlock message={company.error} onRetry={() => void company.reload()} />
          : !company.data ? <RowsSkeleton />
            : <CompanyForm key={company.data.id} company={company.data} onSaved={() => void company.reload()} />}
      </Section>
    </SettingsPage>
  );
}

function CompanyForm({ company, onSaved }: { company: CompanyDetails; onSaved: () => void }) {
  const { refresh } = useSession();
  const [name, setName] = useState(company.name);
  const [website, setWebsite] = useState(company.website ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const dirty = name.trim() !== company.name || website.trim() !== (company.website ?? '');
  useUnsavedGuard(dirty && !busy);
  // Edited again after a save: the confirmation no longer describes the form.
  useEffect(() => { if (dirty) setSaved(false); }, [dirty]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setFields({});
    setSaved(false);
    if (!name.trim()) { setFields({ name: 'Enter the company name' }); return; }
    setBusy(true);
    try {
      const { company: next } = await api.patch<{ company: CompanyDetails }>('/api/companies/current', { name: name.trim(), website: website.trim() });
      setName(next.name);
      setWebsite(next.website ?? '');
      setSaved(true);
      toast.success('Company details saved');
      onSaved();
      // The company's name shows in the switcher and the header: read the session again.
      await refresh();
    } catch (err) {
      setFields(fieldErrors(err));
      setError(formProblem(err, ['name', 'website']));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex max-w-md flex-col gap-3">
      <TextField label="Company name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="organization" required maxLength={100} error={fields.name} />
      <TextField label="Website" value={website} onChange={(e) => setWebsite(e.target.value)} autoComplete="url" inputMode="url" placeholder="example.com" maxLength={300} error={fields.website} optional hint="Leave empty to remove it." />
      {error && <Notice tone="bad">{error}</Notice>}
      {saved && !dirty && <p role="status" className="text-[13px] text-muted-foreground">Saved.</p>}
      <div><BusyButton type="submit" loading={busy} disabled={!dirty}>Save</BusyButton></div>
    </form>
  );
}
