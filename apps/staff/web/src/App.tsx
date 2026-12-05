// The staff app: sign in, then the Companies or Template packs page (tabs in the header; few screens, so no router).
import { useEffect, useState } from 'react';
import { me, signOut, type Staff } from './api';
import { Companies } from './pages/Companies';
import { Packs } from './pages/Packs';
import { SignIn } from './pages/SignIn';

export function App() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<'companies' | 'packs'>('companies');

  const load = () => me().then(setStaff, (e: Error) => setError(e.message));
  useEffect(() => { void load(); }, []);

  if (error) return <main className="center"><p role="alert">{error}</p></main>;
  if (staff === undefined) return <main className="center"><p>Loading…</p></main>;
  if (!staff) return <SignIn onSignedIn={load} />;
  return (
    <div className="shell">
      <header>
        <strong>Qerr staff</strong>
        <nav className="tabs" aria-label="Pages">
          <button type="button" aria-current={page === 'companies' ? 'page' : undefined} onClick={() => setPage('companies')}>Companies</button>
          <button type="button" aria-current={page === 'packs' ? 'page' : undefined} onClick={() => setPage('packs')}>Template packs</button>
        </nav>
        <span className="who">{staff.name} ({staff.email})</span>
        <button type="button" onClick={() => signOut().then(() => setStaff(null))}>Sign out</button>
      </header>
      {page === 'companies' ? <Companies /> : <Packs />}
    </div>
  );
}
