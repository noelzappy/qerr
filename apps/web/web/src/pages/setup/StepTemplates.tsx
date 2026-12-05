// Step 3, Templates: the designs posts are drawn with. With an AI key, a set is drafted from the website (POST /api/templates/draft, then
// GET /api/templates/draft/:activityId until it is done); its samples and the report per kind are shown, and the person can "Use it"
// (the look's publish, which runs the checks, then PUT /api/settings/looks/active), "Tweak" it (SimpleTweaks: colours by role, typeface,
// which designs are on) or "Pick another look". Without a key, a look is picked by hand: one Qerr ships or one of a listed pack. Either
// is copied into a draft look of the company's own (flow.ts takeLook: a shipped look through duplicate, a pack look through import) and
// then shown and used like a drafted set (OwnLook). The starter pack is a copy of the shipped looks and is not offered here.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Loader2, RotateCcw, Sparkles, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { api, ApiError, isAbort } from '../../api';
import { useLoad } from '../../hooks';
import { useAppInfo } from '../../app-info';
import { useSession } from '../../session';
import { errorMessage } from '../../lib/errors';
import { BusyButton, ErrorBlock, FormProblem, Notice } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import type { BrandView } from '../settings/brand-types';
import { SampleStrip } from '../settings/looks/SampleStrip';
import { kindName, kindOrder } from '../settings/looks/look-model';
import type { OwnDetail, PreviewSample } from '../settings/looks/look-types';
import { afterLookChange, lookApi } from '../settings/looks/looks-api';
import { useLookSamples, type SampleState } from '../settings/looks/use-look-samples';
import { SimpleTweaks } from '../templates/SimpleTweaks';
import {
  draftFailure, initialChoice, kindRows, loadDraftRun, lookChoices, saveDraftRun, scopedStore, sessionStore, takeLook, templatesStart,
  type OwnLookRef,
  type LookChoice, type PackSummary, type TemplateDraftResult, type TemplateDraftRun,
} from './flow';
import { StepActions, StepHeader, type StepProps } from './parts';

type Problem = { path: string; message: string };
const POLL_MS = 2000;

// The run of a draft, asked again every two seconds while it is queued or running.
function useDraftRun(id: string | null): { run: TemplateDraftRun | null; error: string } {
  const [run, setRun] = useState<TemplateDraftRun | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setRun(null); setError('');
    if (!id) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const r = await api.get<TemplateDraftRun>(`/api/templates/draft/${id}`);
        if (!live) return;
        setRun(r);
        if (r.status === 'queued' || r.status === 'running') timer = setTimeout(() => void ask(), POLL_MS);
      } catch (e) {
        if (live) setError(errorMessage(e, 'The draft could not be read.'));
      }
    };
    void ask();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [id]);
  return { run, error };
}

// A pack look drawn with the company's brand (POST /api/packs/:slug/versions/:version/try), nothing stored; quiet placeholders without
// a renderer (501), as the looks gallery does.
function usePackSamples(choice: LookChoice | null): SampleState {
  const [state, setState] = useState<SampleState>({ status: 'idle', samples: [], hash: '', error: '' });
  const key = choice?.source === 'pack' ? choice.key : '';
  useEffect(() => {
    if (!choice || choice.source !== 'pack') { setState({ status: 'idle', samples: [], hash: '', error: '' }); return; }
    const controller = new AbortController();
    setState({ status: 'loading', samples: [], hash: '', error: '' });
    const timer = setTimeout(() => {
      api.post<{ samples: PreviewSample[]; superseded?: boolean }>(`/api/packs/${encodeURIComponent(choice.pack.slug)}/versions/${choice.pack.version}/try`, { lookId: choice.lookId }, controller.signal)
        .then((r) => { if (!r.superseded) setState({ status: 'ready', samples: r.samples, hash: key, error: '' }); })
        .catch((e) => {
          if (isAbort(e)) return;
          if (e instanceof ApiError && e.status === 501) setState({ status: 'unavailable', samples: [], hash: '', error: '' });
          else setState({ status: 'error', samples: [], hash: '', error: errorMessage(e, 'The samples could not be made.') });
        });
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

// A look of the company's own, drafted or imported here: its samples, the drafter's report, and Use it / Tweak / Pick another.
function OwnLook({ slug, name, report, kinds, onUsed, onPickAnother }: {
  slug: string; name: string; report: TemplateDraftResult | null; kinds: string[]; onUsed: () => Promise<void>; onPickAnother: () => void;
}) {
  const appInfo = useAppInfo();
  const [version, setVersion] = useState('');
  const [tweaking, setTweaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const samples = useLookSamples({ ref: `own:${slug}`, version });
  const rows = report ? kindRows(report) : [];

  async function useIt() {
    setBusy(true); setError(''); setProblems([]);
    try {
      // the look's own publish: every design that is switched on is checked; then it is the look in use
      await lookApi.publish(slug);
      await lookApi.use(`own:${slug}`);
      afterLookChange();
      appInfo.reload();
      toast.success(`${name} is now in use.`);
      await onUsed();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiError && Array.isArray(e.details)) setProblems(e.details);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <section aria-label={`Samples of ${name}`} className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 className="text-[14px] font-semibold">{name}</h2>
          {report && <p className="text-[12.5px] text-muted-foreground">Started from {report.picked.name || 'a look'}{report.why ? `: ${report.why}` : ''}</p>}
        </div>
        <SampleStrip state={samples} kinds={kinds} lookName={name} />
      </section>

      {report && (
        <section aria-labelledby="draft-report" className="flex flex-col gap-2">
          <h2 id="draft-report" className="text-[14px] font-semibold">What the AI made</h2>
          <p className="text-[12.5px] text-muted-foreground">
            {report.aiCompositions} of {rows.length} kinds of post have a design the AI made for you and that passed the checks. The others keep the look&apos;s own design.
          </p>
          <ul className="divide-y rounded-md border" aria-label="Report per kind of post">
            {rows.map((r) => (
              <li key={r.kind} className="flex items-start gap-2.5 px-3 py-2 text-[13px]">
                {r.ai ? <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" /> : <RotateCcw className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                <div className="min-w-0 flex-1">
                  <span className="font-medium">{kindName(r.kind)}</span>
                  <span className="text-muted-foreground"> · {r.ai ? 'designed by the AI' : 'the look\'s own design'}</span>
                  {!r.ai && r.reasons.length > 0 && <p className="line-clamp-2 text-[12.5px] text-muted-foreground [overflow-wrap:anywhere]" title={r.reasons.join('\n')}>Why: {r.reasons.slice(0, 2).join('; ')}</p>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {report && report.notPassed.length > 0 && (
        <Notice tone="warn" title="Some designs did not pass the checks">
          The look cannot be used until each of these is fixed or switched off (Tweak, Designs):
          <ul className="mt-1 list-disc space-y-0.5 pl-[18px]">
            {report.notPassed.map((n, i) => <li key={`${n.kind}-${n.name}-${i}`} className="[overflow-wrap:anywhere]"><span className="font-medium">{kindName(n.kind)}: {n.name}</span>{n.reasons[0] ? ` (${n.reasons[0]})` : ''}</li>)}
          </ul>
        </Notice>
      )}

      {problems.length > 0 && (
        <ul className="divide-y rounded-md border" aria-label="Checks that did not pass">
          {problems.map((p, i) => (
            <li key={`${p.path}-${i}`} className="flex items-start gap-2.5 px-3 py-2 text-[13px]">
              <X className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Failed" />
              <div className="min-w-0"><div className="font-medium">{p.path}</div><p className="text-[12.5px] text-destructive [overflow-wrap:anywhere]">{p.message}</p></div>
            </li>
          ))}
        </ul>
      )}
      <FormProblem error={error} />

      <div className="flex flex-wrap gap-2">
        <BusyButton className="max-sm:min-h-11" loading={busy} onClick={() => void useIt()}><Check aria-hidden="true" />Use it</BusyButton>
        <Button variant="outline" className="max-sm:min-h-11" aria-expanded={tweaking} disabled={busy} onClick={() => setTweaking(!tweaking)}>Tweak</Button>
        <Button variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={onPickAnother}>Pick another look</Button>
      </div>

      {tweaking && (
        <div className="rounded-lg border p-3 sm:p-4">
          <SimpleTweaks slug={slug} disabled={busy} onChanged={(l: OwnDetail) => setVersion(l.updatedAt ?? String(Date.now()))} />
        </div>
      )}
    </div>
  );
}

// "Pick another look", or the way in without a key: the shipped looks and the listed packs' looks (not the starter pack).
function PickLook({ activeRef, kinds, shipped, taken, onTaken, onBack }: {
  activeRef: string | null; kinds: string[]; shipped: Array<{ ref: string; name: string; description: string }>;
  taken: Map<string, OwnLookRef>; onTaken: (look: OwnLookRef) => void; onBack: (() => void) | null;
}) {
  const packs = useLoad(() => api.get<{ packs: PackSummary[] }>('/api/packs').then((r) => r.packs).catch(() => [] as PackSummary[]), []);
  const choices = useMemo(() => lookChoices(shipped, packs.data ?? []), [shipped, packs.data]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (chosen === null && choices.length) setChosen(initialChoice(activeRef, choices)); }, [choices, chosen, activeRef]);
  const current = choices.find((c) => c.key === chosen) ?? null;
  const shippedSamples = useLookSamples(current?.source === 'shipped' ? { ref: current.ref } : null);
  const packSamples = usePackSamples(current);

  async function proceed() {
    if (!current) return;
    setBusy(true); setError('');
    try {
      const fresh = !taken.has(current.key);
      const look = await takeLook(current, {
        duplicate: (ref, name) => lookApi.duplicate(ref, name),
        importPack: async (slug, version, lookId) => (await api.post<{ look: OwnLookRef }>(`/api/packs/${encodeURIComponent(slug)}/versions/${version}/import`, { lookId })).look,
      }, taken);
      if (fresh) toast.success(`${look.name} was added to your templates. Tweak it if you like, then use it.`);
      onTaken(look);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {current && (
        <section aria-label={`Samples of ${current.name}`} className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h2 className="text-[14px] font-semibold">{current.name}</h2>
            <p className="text-[12.5px] text-muted-foreground">{current.source === 'pack' ? `From ${current.pack.name}. ` : ''}{current.description}</p>
          </div>
          <SampleStrip state={current.source === 'shipped' ? shippedSamples : packSamples} kinds={kinds} lookName={current.name} />
        </section>
      )}
      <fieldset className="min-w-0">
        <legend className="mb-2 text-[14px] font-semibold">Looks</legend>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {choices.map((l) => (
            <label key={l.key} className={cn('flex min-h-11 cursor-pointer flex-col gap-0.5 rounded-md border bg-background p-3 transition-colors hover:border-foreground/40 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
              chosen === l.key && 'border-primary ring-1 ring-primary')}>
              <input type="radio" name="setup-look" className="sr-only" checked={chosen === l.key} onChange={() => setChosen(l.key)} />
              <span className="flex items-center gap-2 text-[13.5px] font-medium">
                {l.name}
                {l.key === activeRef && <span className="text-[12px] font-normal text-muted-foreground">in use</span>}
                {l.source === 'pack' && <span className="text-[12px] font-normal text-muted-foreground">{l.pack.name}</span>}
              </span>
              <span className="line-clamp-1 text-[12.5px] text-muted-foreground" title={l.description}>{l.description}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <FormProblem error={error} />
      <div className="flex flex-wrap gap-2">
        <BusyButton className="max-sm:min-h-11" loading={busy} disabled={!current} onClick={() => void proceed()}>
          {current ? `Start from ${current.name}` : 'Start from this look'}
        </BusyButton>
        {onBack && <Button variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={onBack}>Back to the drafted set</Button>}
      </div>
    </div>
  );
}

export function StepTemplates({ status, reload, next }: StepProps) {
  const list = useLoad(() => lookApi.list(), []);
  const brand = useLoad(() => api.get<BrandView>('/api/settings/brand'), []);
  const { me } = useSession();
  const userId = me?.id;
  const companyId = me?.active?.id;
  const store = useMemo(() => scopedStore(sessionStore(), userId && companyId ? { id: userId, active: { id: companyId } } : null), [userId, companyId]);
  const [runId, setRunId] = useState<string | null>(() => loadDraftRun(store));
  const { run, error: runError } = useDraftRun(runId);
  const start = templatesStart(status);
  const [mode, setMode] = useState<'draft' | 'pick'>(start === 'draft' || runId ? 'draft' : 'pick');
  // a look of the company's own to show (an imported pack look; a drafted set comes from the run)
  const [own, setOwn] = useState<OwnLookRef | null>(null);
  // the looks picked by hand on this screen, so picking one again shows its copy instead of making another
  const taken = useRef(new Map<string, OwnLookRef>());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const website = brand.data?.settings.website ?? '';
  const finish = useCallback(async () => { await reload(); next(); }, [reload, next]);

  if (list.error || brand.error) return <ErrorBlock message={list.error || brand.error} onRetry={() => { void list.reload(); void brand.reload(); }} />;
  if (!list.data || !brand.data) return <div className="flex flex-col gap-3"><Skeleton className="h-7 w-48" /><Skeleton className="h-40" /><Skeleton className="h-48" /></div>;
  const kinds = kindOrder(list.data.catalogue);
  const activeRef = list.data.activeRef;

  async function draft() {
    setBusy(true); setError('');
    try {
      const r = await api.post<{ activityId: string | null }>('/api/templates/draft', { website });
      if (!r.activityId) throw new Error('The draft could not be started. Try again.');
      saveDraftRun(store, r.activityId);
      setRunId(r.activityId);
      setOwn(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function again() { saveDraftRun(store, null); setRunId(null); setError(''); }

  const running = run && (run.status === 'queued' || run.status === 'running');
  const failed = run && (run.status === 'failed' || run.status === 'cancelled');
  const result = run?.status === 'done' ? run.result ?? null : null;

  let body: React.ReactNode;
  if (own) {
    body = <OwnLook key={own.slug} slug={own.slug} name={own.name} report={null} kinds={kinds} onUsed={finish} onPickAnother={() => { setOwn(null); setMode('pick'); }} />;
  } else if (mode === 'pick') {
    body = <PickLook activeRef={activeRef} kinds={kinds} shipped={list.data.shipped} taken={taken.current} onTaken={(look) => setOwn(look)} onBack={result ? () => setMode('draft') : null} />;
  } else if (runId && runError) {
    body = <div className="flex flex-col gap-3"><ErrorBlock message={runError} /><div className="flex gap-2"><Button variant="outline" onClick={again}>Start again</Button><Button variant="ghost" onClick={() => setMode('pick')}>Pick a look by hand</Button></div></div>;
  } else if (runId && (!run || running)) {
    const p = run?.progress;
    body = (
      <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-4" role="status" aria-live="polite">
        <p className="flex items-center gap-2 text-[13.5px] font-medium"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Drafting your templates from {website || 'your website'}</p>
        <p className="text-[12.5px] text-muted-foreground">
          {run?.status === 'queued' ? 'Waiting to start.' : p?.step ? `${p.step}${p.total ? ` (${p.done ?? 0} of ${p.total})` : ''}.` : 'Getting ready.'} Every design is checked before it is kept; this takes a few minutes. You can leave this page and come back.
        </p>
      </div>
    );
  } else if (runId && failed) {
    const f = draftFailure(run!.error);
    body = (
      <div className="flex flex-col gap-3">
        <Notice tone="bad" title="Nothing was drafted">
          {f.message}
          {f.reasons.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-[18px]" aria-label="Why the AI stopped">
              {f.reasons.map((r, i) => <li key={i} className="[overflow-wrap:anywhere]">{r}</li>)}
            </ul>
          )}
        </Notice>
        <div className="flex flex-wrap gap-2">
          {start === 'draft' && <BusyButton variant="outline" loading={busy} onClick={() => { again(); void draft(); }}>Try again</BusyButton>}
          <Button variant="ghost" onClick={() => setMode('pick')}>Pick a look by hand</Button>
        </div>
      </div>
    );
  } else if (runId && result) {
    body = <OwnLook key={result.look.slug} slug={result.look.slug} name={result.look.name} report={result} kinds={kinds} onUsed={finish} onPickAnother={() => setMode('pick')} />;
  } else {
    body = (
      <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-4">
        <p className="text-[13.5px]">The AI reads <span className="font-medium">{website || 'your website'}</span>, picks the look that suits it best, fits it to your brand and redesigns the first design of each kind of post. Every design is checked before it is kept.</p>
        <div className="flex flex-wrap gap-2">
          <BusyButton className="max-sm:min-h-11" loading={busy} disabled={!website} onClick={() => void draft()}><Sparkles aria-hidden="true" />Draft my templates</BusyButton>
          <Button variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={() => setMode('pick')}>Pick a look by hand</Button>
        </div>
        {!website && <p className="text-[12.5px] text-muted-foreground">Add your website on the brand step first.</p>}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <StepHeader title="Templates">
        {start === 'draft' || (runId && mode === 'draft') ? 'The designs your posts are drawn with, drafted from your website. You can change them any time.' : 'The designs your posts are drawn with. Pick a look to start from; you can change it any time.'}
      </StepHeader>
      {status.steps.templates.ownActive && !runId && !own && mode !== 'pick' && (
        <Notice tone="good">A look of your own is in use. Continue, or draft a new set.</Notice>
      )}
      {!status.steps.brand.logo && (mode === 'pick' || own || result) && (
        // the samples are drawn with a placeholder logo until the brand has its own (the renderer says so only on an opened sample)
        <Notice tone="info">The samples show a placeholder logo until you add yours on the <Link to="/setup/brand" className="underline">brand step</Link>. Posts are made only once it is there.</Notice>
      )}
      {body}
      <FormProblem error={error} />
      <StepActions step="templates" busy={busy}
        hidePrimary={!status.steps.templates.done} primary={<Button type="button" variant="outline" className="max-sm:min-h-11" onClick={() => void finish()}>Continue</Button>} />
    </div>
  );
}
