// Storage: where every company's files and the template packs are kept, set once for the whole deployment. The key id and the secret
// are typed here, stored encrypted and never shown again (only their last four); leaving them empty keeps the saved ones. "Test the
// connection" writes, reads back and deletes one probe file. Nothing here changes the bucket's policy or ACLs. Only a staff admin may
// save or test (the server refuses anyone else with 403); a member sees the saved settings read-only, with the reason.
import { useEffect, useState, type FormEvent } from 'react';
import { getStorage, saveStorage, StorageSaveError, testStorage, type StorageProblem, type StorageSettings } from '../api';

type Form = { driver: 'local' | 's3'; endpoint: string; region: string; bucket: string; forcePathStyle: boolean; publicPrefix: string; publicBaseUrl: string; accessKeyId: string; secretAccessKey: string };

const formOf = (s: StorageSettings): Form => ({
  driver: s.driver ?? (s.production ? 's3' : 'local'),
  endpoint: s.endpoint, region: s.region, bucket: s.bucket, forcePathStyle: s.forcePathStyle,
  publicPrefix: s.publicPrefix || 'public/', publicBaseUrl: s.publicBaseUrl, accessKeyId: '', secretAccessKey: '',
});

const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export function Storage({ canChange }: { canChange: boolean }) {
  const [saved, setSaved] = useState<StorageSettings | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [problems, setProblems] = useState<StorageProblem[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const s = await getStorage();
      setSaved(s);
      setForm(formOf(s));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => { void load(); }, []);

  if (!form || !saved) return <main className="page"><h1>Storage</h1>{error ? <p role="alert" className="error">{error}</p> : <p className="muted">Loading…</p>}</main>;

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm({ ...form, [k]: v });
  const problemOf = (field: string) => problems.filter((p) => p.field === field).map((p) => p.message).join(' ');
  const field = (k: keyof Form, label: string, hint?: string, type = 'text') => (
    <label>
      {label}
      <input type={type} value={String(form[k])} autoComplete="off" spellCheck={false} aria-invalid={problemOf(k) ? true : undefined} onChange={(e) => set(k, e.target.value as never)} />
      {hint && <span className="muted">{hint}</span>}
      {problemOf(k) && <span className="error">{problemOf(k)}</span>}
    </label>
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    setProblems([]);
    try {
      const s3 = form.driver === 's3';
      const next = await saveStorage({
        driver: form.driver, publicPrefix: form.publicPrefix,
        ...(s3 ? { endpoint: form.endpoint, region: form.region, bucket: form.bucket, forcePathStyle: form.forcePathStyle, publicBaseUrl: form.publicBaseUrl } : {}),
        ...(s3 && form.accessKeyId.trim() ? { accessKeyId: form.accessKeyId } : {}),
        ...(s3 && form.secretAccessKey.trim() ? { secretAccessKey: form.secretAccessKey } : {}),
      });
      setSaved(next);
      setForm(formOf(next));
      setNotice('Saved. Both apps use the new storage within a few seconds. Test the connection to check it.');
    } catch (err) {
      if (err instanceof StorageSaveError) setProblems(err.problems);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await testStorage();
      if (r.ok) setNotice('The connection works: a test file was written, read back and deleted.');
      else setError(`The connection test failed: ${r.error ?? 'no reason given'}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="page">
      <h1>Storage</h1>
      <p className="muted">Where every company's pictures, renders and the template packs are kept, for the whole deployment. Set it once.</p>
      {saved.notSetUp && <p role="alert" className="error">{saved.notSetUp}</p>}
      {!saved.configured && !saved.production && <p className="muted">Nothing is saved: on this development machine both apps use a local directory (apps/web/.data/storage).</p>}
      {saved.updatedAt && <p className="muted">Last saved {when(saved.updatedAt)}{saved.updatedBy ? ` by ${saved.updatedBy.name ?? 'a former staff member'}` : ''}.</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}

      {!canChange && <p role="note" className="notice">Only a staff admin can change the storage or test the connection. You can see the saved settings here; ask a staff admin to change them.</p>}
      {saved.configured && <p className="muted">Changing the endpoint, bucket or prefix later does not move any file: pictures, renders and template packs already stored stay in the old place and can no longer be found. Change them only before the deployment is in use, or copy the files across first.</p>}
      <form className="storage-form" onSubmit={submit}>
        <fieldset disabled={!canChange}>
          <legend>Kind</legend>
          <label className="inline"><input type="radio" name="driver" checked={form.driver === 's3'} onChange={() => set('driver', 's3')} /> S3-compatible bucket (Hetzner Object Storage)</label>
          {!saved.production && <label className="inline"><input type="radio" name="driver" checked={form.driver === 'local'} onChange={() => set('driver', 'local')} /> Local directory (development only)</label>}
          {problemOf('driver') && <span className="error">{problemOf('driver')}</span>}
        </fieldset>
        {/* Disabled for a member: the fields show the saved settings and cannot be changed. */}
        <fieldset disabled={!canChange} className="plain">
        {field('publicPrefix', 'Public prefix', 'The folder Buffer fetches posted media from, ending with /. Only media about to be posted goes there.')}
        {form.driver === 's3' && (
          <>
            {field('endpoint', 'Endpoint', 'The host only, for example https://fsn1.your-objectstorage.com')}
            {field('region', 'Region', 'For Hetzner, the location (fsn1, nbg1, hel1); found from the endpoint when left empty.')}
            {field('bucket', 'Bucket')}
            {field('publicBaseUrl', 'Public base URL', 'The bucket\'s public address, for example https://bucket.fsn1.your-objectstorage.com')}
            <label className="inline"><input type="checkbox" checked={form.forcePathStyle} onChange={(e) => set('forcePathStyle', e.target.checked)} /> Path-style addresses (endpoint/bucket/key)</label>
            {field('accessKeyId', 'Access key id', saved.keyIdLast4 ? `Saved, ending in ${saved.keyIdLast4}. Leave empty to keep it.` : undefined, 'password')}
            {field('secretAccessKey', 'Secret key', saved.secretLast4 ? `Saved, ending in ${saved.secretLast4}. Leave empty to keep it.` : undefined, 'password')}
          </>
        )}
        </fieldset>
        {canChange && (
          <p className="row">
            <button type="submit" disabled={busy}>Save</button>
            <button type="button" className="secondary" disabled={busy || !saved.configured} onClick={() => void test()}>Test the connection</button>
          </p>
        )}
      </form>
    </main>
  );
}
