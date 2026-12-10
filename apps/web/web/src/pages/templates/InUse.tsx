// Templates, In use: the look the company's posts are drawn with, for every role. Its name and where it came from, a sample of each design
// switched on (GET /api/looks/designs/:kind), and each design's "when to use this template" rule. Owners and admins also get:
//   Tweak                         the simple tweaks (SimpleTweaks) of an own look in use
//   Make a copy to tweak          a shipped look is read only: a copy of the company's own, tweaked and then used ("Use it": publish, then use)
//   Draft again from the website  POST /api/templates/draft with the saved brand's website, then the setup's templates step shows the run
//                                 (pages/setup/StepTemplates.tsx); until the brand is saved it is off and says to save the brand first
//   Check and publish             the look's publish (the gate) after a change made it a draft again
//   Edit rule                     the TemplateRule editor (PATCH /api/settings/looks/:slug/compositions/:id/rule)
// Editors read all of it and change nothing; the server refuses each of these routes to them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Copy, Loader2, SlidersHorizontal, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '../../api';
import { useAppInfo } from '../../app-info';
import { useLoad } from '../../hooks';
import { errorMessage } from '../../lib/errors';
import { useSession } from '../../session';
import { BusyButton, EmptyBlock, ErrorBlock, FormPanel, FormProblem, Notice, ToneBadge } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { describeRule } from '../library/rule-form';
import { useCalendarEntries, type CalendarChoice } from '../library/RuleEditor';
import { saveDraftRun, scopedStore, sessionStore, stepPath } from '../setup/flow';
import { kindName, kindOrder, kindsSummary, originText } from '../settings/looks/look-model';
import type { OwnDetail } from '../settings/looks/look-types';
import { afterLookChange, lookApi } from '../settings/looks/looks-api';
import { SampleStrip } from '../settings/looks/SampleStrip';
import { TemplateRule } from '../settings/looks/TemplateRule';
import { useLookSamples } from '../settings/looks/use-look-samples';
import { SimpleTweaks } from './SimpleTweaks';
import { designsByKind } from './simple-tweaks';
import { pictureIndex, templatesApi, type DesignPicture, type InUseDesign, type InUseLook } from './templates-api';

// The pictures of one kind: drawing, drawn, not drawn (it can be asked for again), or not available on this server. `notice`: the server's
// one line about every picture of the kind (a company with no logo yet: they are drawn without one).
export interface KindPictures { status: 'loading' | 'ready' | 'unavailable' | 'error'; pictures: DesignPicture[]; notice?: string }

type Problem = { path: string; message: string };

// A kind's answer as its pictures. A request replaced by a newer one (the same person's other tab), a kind none of whose pictures could be
// drawn (a busy queue, a time-out) and a failed request are each `error`, which the tab offers to ask again; a server without a renderer
// (501) is `unavailable`.
export function kindPictures(answer: { designs: DesignPicture[]; superseded?: boolean; notice?: string } | null, error?: unknown): KindPictures {
  if (!answer) return { status: error instanceof ApiError && error.status === 501 ? 'unavailable' : 'error', pictures: [] };
  if (answer.superseded) return { status: 'error', pictures: [] };
  const notice = answer.notice ? { notice: answer.notice } : {};
  if (answer.designs.length > 0 && answer.designs.every((d) => !d.ok)) return { status: 'error', pictures: answer.designs, ...notice };
  return { status: 'ready', pictures: answer.designs, ...notice };
}

// The line the server says about every sample (the same for each kind, so the tab says it once), or null.
export const picturesNotice = (pictures: Record<string, KindPictures>): string | null =>
  Object.values(pictures).find((p) => p.status !== 'loading' && p.notice)?.notice ?? null;

// A picture of each switched-on design of each kind of the look in use, and `retry` to ask for one kind's again. `version` changes when the
// look does (a tweak, a publish), so the pictures are asked for again.
function usePictures(look: InUseLook | null, version: string): { pictures: Record<string, KindPictures>; retry: (kind: string) => void } {
  const [state, setState] = useState<Record<string, KindPictures>>({});
  const kinds = useMemo(() => [...new Set((look?.compositions ?? []).filter((c) => c.enabled).map((c) => c.kind))], [look]);
  const key = look ? `${look.ref}|${version}|${kinds.join(',')}` : '';
  // Each kind's latest request: an answer counts only while its request is still the latest for its kind and the look has not changed.
  const latest = useRef<{ key: string; asked: Record<string, number> }>({ key: '', asked: {} });
  const ask = useCallback((kind: string) => {
    const at = latest.current, n = (at.asked[kind] ?? 0) + 1;
    at.asked[kind] = n;
    const current = () => latest.current === at && at.asked[kind] === n;
    setState((s) => ({ ...s, [kind]: { status: 'loading', pictures: [] } }));
    templatesApi.designs(kind).then((a) => {
      if (current()) setState((s) => ({ ...s, [kind]: kindPictures(a) }));
    }).catch((e) => {
      if (current()) setState((s) => ({ ...s, [kind]: kindPictures(null, e) }));
    });
  }, []);
  useEffect(() => {
    latest.current = { key, asked: {} };
    setState({});
    if (!look) return;
    for (const kind of kinds) ask(kind);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { pictures: state, retry: ask };
}

function DesignCard({ design, all, look, pictures, entries, isAdmin, onEditRule }: {
  design: InUseDesign; all: InUseDesign[]; look: InUseLook; pictures: KindPictures | undefined; entries: CalendarChoice[]; isAdmin: boolean; onEditRule?: (d: InUseDesign) => void;
}) {
  const at = pictureIndex(all, design);
  const picture = at === null ? undefined : pictures?.pictures.find((p) => p.index === at);
  const name = kindName(design.kind);
  const lines = look.source === 'shipped' ? ['Any post of this kind may use it.'] : describeRule(design.rule, 'template', entries);
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-md border bg-background p-2">
      {picture?.ok && picture.image ? (
        <img src={picture.image} alt={`${look.name}: ${design.name}, a ${name.toLowerCase()} post`} loading="lazy" className="aspect-[4/5] w-full rounded-sm border object-cover" />
      ) : (
        <div className={`relative flex aspect-[4/5] w-full items-end justify-center rounded-sm bg-muted/50 p-1 text-center text-[11px] text-muted-foreground ${pictures?.status === 'loading' && design.enabled ? 'animate-pulse bg-muted' : ''}`}
          title={picture && !picture.ok ? picture.error : undefined}>
          {pictures?.status === 'loading' && design.enabled && <Loader2 className="absolute inset-0 m-auto size-4 animate-spin text-muted-foreground/70" aria-hidden="true" />}
          <span className="max-w-full truncate">{design.enabled ? name : 'Switched off'}</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="min-w-0 truncate text-[13px] font-medium" title={design.name}>{design.name}</span>
        {!design.enabled && <ToneBadge tone="quiet">Off</ToneBadge>}
        {design.hasDraft && <ToneBadge tone="info">Draft waiting</ToneBadge>}
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-[11.5px] font-medium text-muted-foreground">When to use it</span>
        <ul className="list-disc space-y-0.5 pl-4 text-[12px] leading-snug">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
      </div>
      {isAdmin && look.source === 'own' && design.id && onEditRule && (
        <Button type="button" size="sm" variant="ghost" className="mt-auto self-start max-sm:min-h-11" onClick={() => onEditRule(design)}>Edit rule</Button>
      )}
    </li>
  );
}

export interface InUseViewProps {
  look: InUseLook | null;
  isAdmin: boolean;
  pictures: Record<string, KindPictures>;
  kinds?: string[];
  entries?: CalendarChoice[];
  busy?: string;
  error?: string;
  problems?: Problem[];
  onTweak?: () => void;
  tweaking?: boolean;
  onCopy?: () => void;
  onDraftAgain?: () => void;
  // Why drafting again is off (the brand is not saved yet: the website would be the example brand's), or null.
  draftBlocked?: string | null;
  onPublish?: () => void;
  onEditRule?: (d: InUseDesign) => void;
  onRetry?: (kind: string) => void; // ask again for a kind's samples
  children?: React.ReactNode;
}

// The tab as drawn from what was loaded (no requests of its own), so it can be tested for each role.
export function InUseView({ look, isAdmin, pictures, kinds, entries = [], busy = '', error = '', problems = [], onTweak, tweaking, onCopy, onDraftAgain, draftBlocked = null, onPublish, onEditRule, onRetry, children }: InUseViewProps) {
  if (!look) {
    return <EmptyBlock title="No look is in use">Posts are drawn with the brand pack&apos;s own look. {isAdmin ? 'Pick one in the Library tab, or under Advanced.' : 'An owner or admin picks one.'}</EmptyBlock>;
  }
  const groups = designsByKind(look.compositions, kinds ?? kindOrder(null));
  const counts = Object.fromEntries(groups.map((g) => [g.kind, g.designs.filter((d) => d.enabled).length]));
  const from = originText(look.origin, (r) => (look.pack && r === `pack:${look.pack.slug}` ? look.pack.name : look.basedOn?.ref === r ? look.basedOn.name : null));
  const waiting = look.compositions.filter((c) => c.hasDraft);
  const notice = picturesNotice(pictures);
  const off = !!busy;
  return (
    <div className="flex flex-col gap-5">
      <section aria-labelledby="in-use-title" className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[12px] font-medium text-muted-foreground">Your posts are drawn with</span>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="in-use-title" className="text-[18px] font-semibold leading-tight">{look.name}</h2>
              {look.source === 'own' && look.status === 'draft' && <ToneBadge tone="warn" dot>Changes not checked</ToneBadge>}
              {look.needsAttention && <ToneBadge tone="bad" dot>Needs attention</ToneBadge>}
            </div>
            <p className="text-[13px] text-muted-foreground">{[from, kindsSummary(counts)].filter(Boolean).join(' · ')}</p>
          </div>
          {isAdmin && (
            <div className="flex flex-wrap gap-2">
              {look.source === 'own'
                ? <Button type="button" variant="outline" className="max-sm:min-h-11" aria-expanded={!!tweaking} disabled={off} onClick={onTweak}><SlidersHorizontal aria-hidden="true" />Tweak</Button>
                : <BusyButton variant="outline" className="max-sm:min-h-11" loading={busy === 'copy'} disabled={off} onClick={onCopy}><Copy aria-hidden="true" />Make a copy to tweak</BusyButton>}
              <BusyButton variant="outline" className="max-sm:min-h-11" loading={busy === 'draft'} disabled={off || !!draftBlocked} aria-describedby={draftBlocked ? 'draft-blocked' : undefined} onClick={onDraftAgain}><Sparkles aria-hidden="true" />Draft again from the website</BusyButton>
            </div>
          )}
        </div>
        {isAdmin && draftBlocked && (
          <p id="draft-blocked" className="text-[12.5px] text-muted-foreground">{draftBlocked} <Link className="font-medium text-foreground underline underline-offset-2" to={stepPath('brand')}>Go to the brand step</Link></p>
        )}
        {look.source === 'shipped' && (
          <p className="text-[12.5px] text-muted-foreground">One of the looks Qerr ships. It cannot be changed itself{isAdmin ? ': make a copy of your own to tweak it.' : '.'}</p>
        )}
        {look.needsAttention && (
          <Notice tone="bad" title="Qerr cannot draw this look as it is.">{isAdmin ? <>Open it under <Link className="underline" to={`/templates/advanced/${look.slug}`}>Advanced</Link> to see what is wrong.</> : 'An owner or admin needs to fix it.'}</Notice>
        )}
        {look.source === 'own' && look.status === 'draft' && !look.needsAttention && (
          <Notice tone="warn" title="Changes wait to be checked."
            actions={isAdmin ? <BusyButton size="sm" loading={busy === 'publish'} disabled={off} onClick={onPublish}><Check aria-hidden="true" />Check and publish</BusyButton> : undefined}>
            {isAdmin ? 'Every design switched on is drawn and checked again before the look counts as ready.' : 'An owner or admin checks and publishes them.'}
          </Notice>
        )}
        {waiting.length > 0 && (
          <Notice tone="info" title={`${waiting.length} ${waiting.length === 1 ? 'design waits' : 'designs wait'} to be published.`}>
            {waiting.map((d) => `${kindName(d.kind)}: ${d.name}`).join('; ')}. Posts keep the published design{waiting.length === 1 ? '' : 's'} until then.
            {isAdmin && look.slug && <> <Link className="underline" to={`/templates/advanced/${look.slug}?tab=designs`}>Review them under Advanced</Link>.</>}
          </Notice>
        )}
        {problems.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-[18px] text-[12.5px] text-destructive" aria-label="Checks that did not pass">
            {problems.slice(0, 10).map((p, i) => <li key={`${p.path}-${i}`} className="[overflow-wrap:anywhere]"><span className="font-medium">{p.path}</span>: {p.message}</li>)}
          </ul>
        )}
        <FormProblem error={error} />
        {!isAdmin && <p className="text-[12.5px] text-muted-foreground">Only an owner or admin changes templates.</p>}
      </section>

      {children}

      {notice && (
        <p role="note" className="text-[12.5px] text-muted-foreground">
          {notice}.{isAdmin && <> <Link className="font-medium text-foreground underline underline-offset-2" to="/settings/brand/logos">Upload your logo</Link></>}
        </p>
      )}

      {groups.map((g) => {
        const status = pictures[g.kind]?.status;
        return (
          <section key={g.kind} aria-labelledby={`kind-${g.kind}`} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h3 id={`kind-${g.kind}`} className="text-[14px] font-semibold">{kindName(g.kind)}</h3>
              <span className="text-[12.5px] text-muted-foreground">{g.designs.length} {g.designs.length === 1 ? 'design' : 'designs'}</span>
              {status === 'unavailable' && <span className="text-[12px] text-muted-foreground">Samples appear here once previews are switched on</span>}
              {status === 'error' && (
                <span className="inline-flex flex-wrap items-baseline gap-x-2 text-[12px] text-muted-foreground">
                  The samples could not be drawn.
                  {onRetry && <Button type="button" size="sm" variant="link" className="h-auto p-0 text-[12px] max-sm:min-h-11" onClick={() => onRetry(g.kind)}>Try again</Button>}
                </span>
              )}
            </div>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {g.designs.map((d) => (
                <DesignCard key={`${d.kind}-${d.position}-${d.id ?? ''}`} design={d} all={look.compositions} look={look} pictures={pictures[g.kind]} entries={entries} isAdmin={isAdmin} onEditRule={onEditRule} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

// A copy of a shipped look, made to be tweaked: its samples, the simple tweaks, and "Use it" (the look's publish, then use).
function CopyPanel({ copy, kinds, onUsed, onClose }: { copy: { slug: string; name: string }; kinds: string[]; onUsed: () => Promise<void>; onClose: () => void }) {
  const appInfo = useAppInfo();
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const samples = useLookSamples({ ref: `own:${copy.slug}`, version });
  async function useIt() {
    setBusy(true); setError(''); setProblems([]);
    try {
      await lookApi.publish(copy.slug);
      await lookApi.use(`own:${copy.slug}`);
      afterLookChange();
      appInfo.reload();
      toast.success(`${copy.name} is now in use.`);
      await onUsed();
    } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiError && Array.isArray(e.details)) setProblems(e.details as Problem[]);
    } finally { setBusy(false); }
  }
  return (
    <section aria-label={`Your copy: ${copy.name}`} className="flex flex-col gap-3 rounded-lg border p-3 sm:p-4">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-[14px] font-semibold">{copy.name}</h2>
        <p className="text-[12.5px] text-muted-foreground">Your own copy. Tweak it, then use it. It is also listed under Advanced.</p>
      </div>
      <SampleStrip state={samples} kinds={kinds} lookName={copy.name} />
      <SimpleTweaks slug={copy.slug} disabled={busy} onChanged={(l: OwnDetail) => setVersion(l.updatedAt ?? String(Date.now()))} />
      {problems.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-[18px] text-[12.5px] text-destructive" aria-label="Checks that did not pass">
          {problems.slice(0, 10).map((p, i) => <li key={`${p.path}-${i}`} className="[overflow-wrap:anywhere]"><span className="font-medium">{p.path}</span>: {p.message}</li>)}
        </ul>
      )}
      <FormProblem error={error} />
      <div className="flex flex-wrap gap-2">
        <BusyButton className="max-sm:min-h-11" loading={busy} onClick={() => void useIt()}><Check aria-hidden="true" />Use it</BusyButton>
        <Button variant="ghost" className="max-sm:min-h-11" disabled={busy} onClick={onClose}>Not now</Button>
      </div>
    </section>
  );
}

export const BRAND_NOT_SAVED = 'Your brand is not saved yet: templates are drafted from your own brand and website, so save your brand first.';

export function InUse({ isAdmin }: { isAdmin: boolean }) {
  const loaded = useLoad(() => templatesApi.inUse(), []);
  const look = loaded.data ?? null;
  const [version, setVersion] = useState('');
  const { pictures, retry } = usePictures(look, version);
  const needsEntries = !!look?.compositions.some((c) => (c.rule?.calendarEntryIds.length ?? 0) > 0);
  const { entries } = useCalendarEntries(needsEntries);
  const { me } = useSession();
  const navigate = useNavigate();
  // The saved brand (GET /api/settings/brand): a draft starts from its website, and only once it is saved; until then the brand read is the
  // example pack's, and drafting from its website would draft, and spend, for that example (the server refuses it too).
  const [savedBrand, setSavedBrand] = useState<{ saved: boolean; website: string } | null>(null);
  useEffect(() => {
    if (!isAdmin) return;
    let live = true;
    api.get<{ saved: boolean; settings: { website?: string } }>('/api/settings/brand')
      .then((b) => { if (live) setSavedBrand({ saved: b.saved, website: b.settings.website ?? '' }); })
      .catch(() => { if (live) setSavedBrand(null); });
    return () => { live = false; };
  }, [isAdmin]);
  const draftBlocked = savedBrand && !savedBrand.saved ? BRAND_NOT_SAVED : null;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [tweaking, setTweaking] = useState(false);
  const [copy, setCopy] = useState<{ slug: string; name: string } | null>(null);
  const [ruleOf, setRuleOf] = useState<InUseDesign | null>(null);

  if (loaded.error) return <ErrorBlock message={loaded.error} onRetry={() => void loaded.reload()} />;
  if (loaded.loading && !loaded.data) return <div className="flex flex-col gap-3"><Skeleton className="h-28" /><Skeleton className="h-64" /></div>;

  const refresh = async () => { setVersion(String(Date.now())); await loaded.reload(); };
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what); setError(''); setProblems([]);
    try { await fn(); } catch (e) {
      setError(errorMessage(e));
      if (e instanceof ApiError && Array.isArray(e.details)) setProblems(e.details as Problem[]);
    } finally { setBusy(''); }
  };

  const makeCopy = () => run('copy', async () => {
    if (!look) return;
    const made = await lookApi.duplicate(look.ref);
    setCopy({ slug: made.slug, name: made.name });
    toast.success(`${made.name} was made from ${look.name}.`);
  });
  const draftAgain = () => run('draft', async () => {
    if (!savedBrand?.saved) throw new Error(BRAND_NOT_SAVED);
    const website = savedBrand.website;
    if (!website) throw new Error('Add your website in Settings, Brand first.');
    const r = await templatesApi.draft(website);
    if (!r.activityId) throw new Error('The draft could not be started. Try again.');
    // the setup's templates step shows the run (its progress, what the AI made, Use it), as it does for a first draft
    saveDraftRun(scopedStore(sessionStore(), me?.id && me.active ? { id: me.id, active: { id: me.active.id } } : null), r.activityId);
    navigate(stepPath('templates'));
  });
  const publish = () => run('publish', async () => {
    if (!look?.slug) return;
    await lookApi.publish(look.slug);
    afterLookChange();
    toast.success(`${look.name} was checked and published.`);
    await refresh();
  });

  return (
    <>
      <InUseView look={look} isAdmin={isAdmin} pictures={pictures} onRetry={retry} entries={entries} busy={busy} error={error} problems={problems}
        tweaking={tweaking} onTweak={() => setTweaking(!tweaking)} onCopy={() => void makeCopy()} onDraftAgain={() => void draftAgain()} draftBlocked={draftBlocked} onPublish={() => void publish()} onEditRule={setRuleOf}>
        {isAdmin && tweaking && look?.source === 'own' && look.slug && (
          <section aria-label="Tweak the look in use" className="rounded-lg border p-3 sm:p-4">
            <SimpleTweaks slug={look.slug} disabled={!!busy} onChanged={() => void refresh()} />
          </section>
        )}
        {isAdmin && copy && <CopyPanel key={copy.slug} copy={copy} kinds={kindOrder(null)} onUsed={async () => { setCopy(null); await refresh(); }} onClose={() => setCopy(null)} />}
      </InUseView>
      {isAdmin && look?.slug && (
        <FormPanel open={!!ruleOf} variant="dialog" size="md" title={ruleOf ? `${kindName(ruleOf.kind)}: ${ruleOf.name}` : ''} onClose={() => setRuleOf(null)} dismissOnOutside
          description="When posts may use this design. A rule is not part of what is drawn: saving it changes no picture.">
          {ruleOf?.id && <TemplateRule look={{ slug: look.slug }} design={{ id: ruleOf.id, rule: ruleOf.rule }} title="When to use this template"
            onLook={(l) => { const d = l.compositions.find((c) => c.id === ruleOf.id); setRuleOf(d ? { ...ruleOf, rule: d.rule ?? null } : null); toast.success('Rule saved'); void loaded.reload(); }} />}
        </FormPanel>
      )}
    </>
  );
}
