// Template packs: upload a pack file to see its problems and a sample picture of every composition (drawn over the fictional demo
// brand), publish it as the next version once every composition passed, and list or hide a pack for companies. A check or a publish runs
// in the background on the server: the page asks for its progress every 2 seconds until it is done or failed. Every text here is data
// from the pack or the server, shown as text (React escapes it); pictures are data: URIs from the server or its own preview route.
import { useCallback, useEffect, useState } from 'react';
import { getPackRun, listPacks, setPackStatus, startPackRun, type PackCheckResult, type PackItem, type PackRun, type PackStatus } from '../api';
import { runProgressText } from '../pack-run-view';

const date = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const POLL_MS = 2000;
const MAX_POLL_FAILURES = 3;

export function Packs() {
  const [packs, setPacks] = useState<PackItem[] | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<PackCheckResult | null>(null);
  const [run, setRun] = useState<PackRun | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try { setPacks(await listPacks()); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // The run in progress: asked for again every 2 seconds until it is done or failed, then its answer is shown. A failed ask (a network
  // blip) is tried again; the page gives up after MAX_POLL_FAILURES in a row.
  const [pollFailures, setPollFailures] = useState(0);
  useEffect(() => {
    if (!run || run.status === 'done' || run.status === 'failed') return;
    let gone = false;
    const timer = setTimeout(() => {
      getPackRun(run.id).then((next) => { if (!gone) { setPollFailures(0); setRun(next); } }, (e: Error) => {
        if (gone) return;
        if (pollFailures + 1 < MAX_POLL_FAILURES) { setPollFailures(pollFailures + 1); setRun({ ...run }); return; }
        setError(`${e.message}. The ${run.kind} goes on on the server; check the pack list later.`); setRun(null); setBusy(null); setPollFailures(0);
      });
    }, POLL_MS);
    return () => { gone = true; clearTimeout(timer); };
  }, [run, pollFailures]);

  useEffect(() => {
    if (!run || (run.status !== 'done' && run.status !== 'failed')) return;
    setBusy(null);
    if (run.kind === 'check') {
      if (run.status === 'done') setResult({ problems: run.problems, previews: run.previews });
      else setError(run.error ?? 'The check failed');
    } else if (run.status === 'done' && run.result) {
      setNotice(`Published "${run.result.pack.slug}" as version ${run.result.version}. It is ${run.result.pack.status === 'listed' ? 'listed' : 'hidden until you list it'}.`);
      setResult(null); setFile(null);
      void load();
    } else {
      setError(run.error ?? 'The pack was not published');
      if (run.problems.length) setResult((old) => ({ problems: run.problems, previews: run.previews.length ? run.previews : old?.previews ?? [] }));
    }
  }, [run, load]);

  const start = async (kind: 'check' | 'publish') => {
    if (!file) return;
    setConfirming(false); setBusy(kind); setError(null); setNotice(null); setRun(null);
    if (kind === 'check') setResult(null);
    try {
      const r = await startPackRun(kind, file);
      if (r.ok) {
        setRun(await getPackRun(r.runId));
      } else {
        setBusy(null);
        setError(r.error);
        if (r.problems.length) setResult((old) => ({ problems: r.problems, previews: kind === 'publish' ? old?.previews ?? [] : [] }));
      }
    } catch (e) {
      setBusy(null);
      setError((e as Error).message);
    }
  };

  const changeStatus = async (p: PackItem, status: PackStatus) => {
    setBusy(p.slug); setError(null); setNotice(null);
    try {
      await setPackStatus(p.slug, status);
      setNotice(`"${p.name}" is ${status === 'listed' ? 'listed: companies can see and import it' : 'hidden from companies'}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      await load();
    }
  };

  const failed = result?.previews.filter((p) => !p.passed).length ?? 0;
  const canPublish = !!file && !!result && result.problems.length === 0 && busy === null;

  return (
    <main className="page">
      <h1>Template packs</h1>
      {notice && <p role="status" className="notice">{notice}</p>}
      {error && <p role="alert" className="error">{error}</p>}

      <section>
        <h2>Upload a pack</h2>
        <p className="muted">One .json pack file (format qerr-pack/1, at most 24 MB). Checking draws every composition with sample, stress and short copy over the demo brand, one picture at a time, so a large pack takes minutes; it runs on the server, and you can leave this page open to follow it. Nothing is stored until you publish.</p>
        <div className="row">
          <input type="file" accept=".json,application/json" aria-label="Pack file" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); setConfirming(false); }} />
          <button type="button" disabled={!file || busy !== null} onClick={() => void start('check')}>{busy === 'check' ? 'Checking…' : 'Check'}</button>
          <button type="button" disabled={!canPublish} onClick={() => setConfirming(true)}>{busy === 'publish' ? 'Publishing…' : 'Publish'}</button>
        </div>
        {confirming && (
          <div className="confirm" role="alertdialog" aria-labelledby="publish-question" onKeyDown={(e) => { if (e.key === 'Escape') setConfirming(false); }}>
            <p id="publish-question">Publish this pack as its next version? A published version never changes. A new pack starts hidden.</p>
            <div className="row">
              <button type="button" onClick={() => void start('publish')}>Publish</button>
              <button type="button" className="secondary" autoFocus onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          </div>
        )}
        {run && (run.status === 'queued' || run.status === 'running') && (
          <div className="pack-run" role="status" aria-live="polite">
            <progress max={Math.max(1, run.progress.looksTotal)} value={run.status === 'queued' ? 0 : run.progress.looksDone} aria-label={run.kind === 'check' ? 'Check progress' : 'Publish progress'} />
            <span>{runProgressText(run)}</span>
          </div>
        )}
        {result && (
          <div className="pack-result">
            {result.problems.length === 0
              ? <p className="notice">No problems: every composition passed ({result.previews.length}).</p>
              : (
                <>
                  <p className="error">{result.problems.length} problem{result.problems.length === 1 ? '' : 's'}{failed ? `; ${failed} composition${failed === 1 ? '' : 's'} failed the checks` : ''}:</p>
                  <ul className="problems">{result.problems.slice(0, 200).map((p, i) => <li key={i}>{p}</li>)}</ul>
                </>
              )}
            {result.previews.length > 0 && (
              <div className="previews">
                {result.previews.map((p) => (
                  <figure key={`${p.lookId}/${p.kind}/${p.index}`} className={p.passed ? undefined : 'failed'}>
                    {p.image ? <img src={p.image} alt={`${p.lookId}, ${p.kind} ${p.index + 1}`} /> : <div className="no-image">Not drawn</div>}
                    <figcaption>
                      <strong>{p.lookId}</strong> · {p.kind} {p.index + 1} · {p.name}
                      {p.checks.filter((c) => !c.passed || c.message).map((c) => <span key={c.name} className={c.passed ? 'muted' : 'error'}>{c.message ?? c.name}</span>)}
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      <section>
        <h2>Published packs</h2>
        {packs === null ? <p className="muted">Loading…</p> : packs.length === 0 ? <p className="muted">No packs yet.</p> : packs.map((p) => (
          <article key={p.slug} className="pack">
            <div className="row">
              <strong>{p.name}</strong>
              <span className="muted">{p.slug}</span>
              <span className={`status status-${p.status === 'listed' ? 'active' : 'waiting'}`}>{p.status}</span>
              <button type="button" className="secondary" disabled={busy !== null} onClick={() => void changeStatus(p, p.status === 'listed' ? 'hidden' : 'listed')}>
                {p.status === 'listed' ? 'Hide' : 'List'}
              </button>
            </div>
            {p.description && <p className="muted">{p.description}</p>}
            {p.versions.map((v) => (
              <details key={v.version}>
                <summary>Version {v.version} · {date(v.publishedAt)} · {v.files} file{v.files === 1 ? '' : 's'} · {v.previews.length} picture{v.previews.length === 1 ? '' : 's'}{v.publishedByStaffId ? '' : ' · seeded by the app'}</summary>
                <div className="previews">
                  {v.previews.map((x) => (
                    <figure key={x.url}>
                      <img src={x.url} alt={`${x.lookId}, ${x.kind} ${x.index + 1}`} loading="lazy" />
                      <figcaption>{x.lookId} · {x.kind} {x.index + 1}</figcaption>
                    </figure>
                  ))}
                </div>
              </details>
            ))}
          </article>
        ))}
      </section>
    </main>
  );
}
