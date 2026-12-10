// The staff app: sign in, then the Companies, Template packs, Storage or Staff page (tabs in the header; few screens, so no router).
import { useEffect, useState } from 'react';
import { me, signOut, type Staff } from './api';
import { Companies } from './pages/Companies';
import { Packs } from './pages/Packs';
import { SignIn } from './pages/SignIn';
import { Staff as StaffPage } from './pages/Staff';
import { Storage } from './pages/Storage';

type Page = 'companies' | 'packs' | 'storage' | 'staff';

export function App() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>('companies');

  const load = () => me().then(setStaff, (e: Error) => setError(e.message));
  useEffect(() => { void load(); }, []);

  if (error) return <main className="center"><p role="alert">{error}</p></main>;
  if (staff === undefined) return <main className="center"><p>Loading…</p></main>;
  if (!staff) return <SignIn onSignedIn={load} />;
  const tab = (p: Page, label: string) => (
    <button type="button" aria-current={page === p ? 'page' : undefined} onClick={() => setPage(p)}>{label}</button>
  );
  return (
    <div className="shell">
      <header>
        <strong>Qerr staff</strong>
        <nav className="tabs" aria-label="Pages">
          {tab('companies', 'Companies')}
          {tab('packs', 'Template packs')}
          {tab('storage', 'Storage')}
          {tab('staff', 'Staff')}
        </nav>
        <span className="who">{staff.name} ({staff.email}){staff.role === 'admin' ? ' · staff admin' : ''}</span>
        <button type="button" onClick={() => signOut().then(() => setStaff(null))}>Sign out</button>
      </header>
      {page === 'companies' ? <Companies />
        : page === 'packs' ? <Packs />
        : page === 'storage' ? <Storage canChange={staff.role === 'admin'} />
        : <StaffPage me={staff} onSelfChanged={() => void load()} />}
    </div>
  );
}
