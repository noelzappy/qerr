// Templates, Library: the template packs Qerr publishes (GET /api/packs), the starter pack among them, for browsing and import; and the
// company's imported looks (GET /api/packs/imports) with any newer version of their pack. Every role browses the packs and their stored
// previews; a look with none stored (the starter pack's) is drawn with the company's brand once its card is on screen, one look at a time
// (library-samples.ts). Owners and admins also get:
//   Try with my brand    POST /api/packs/:slug/versions/:v/try (a pack look drawn with the company's brand, nothing stored)
//   Import               POST /api/packs/:slug/versions/:v/import (a draft look of the company's own; its pack's rules come with it)
//   Update to version N  only through its dialog (updateMessage; templatesApi.update needs the dialog's confirmation), then
//                        POST /api/packs/imports/:slug/update: in place as drafts for an unedited look, a new look beside an edited one
// An update in place clears "update available" at once, while its designs still wait to be published: the list says how many wait.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Download, Eye, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, isAbort } from '../../api';
import { useLoad } from '../../hooks';
import { errorMessage } from '../../lib/errors';
import { BusyButton, ConfirmAction, EmptyBlock, ErrorBlock, FormProblem, Notice, ToneBadge } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { kindName, kindOrder, kindsSummary, originText } from '../settings/looks/look-model';
import { SampleStrip } from '../settings/looks/SampleStrip';
import type { SampleState } from '../settings/looks/use-look-samples';
import { liveSamplesNote, useLibrarySamples, useOnScreen } from './library-samples';
import { confirmUpdate, lookPreviews, templatesApi, updateMessage, waitingDesigns, type ImportedLook, type LibraryPack, type PackLook, type UpdateResult } from './templates-api';

const IDLE: SampleState = { status: 'idle', samples: [], hash: '', error: '' };
const KINDS = kindOrder(null);

// A pack look drawn with the company's brand, nothing stored; quiet placeholders without a renderer (501).
function useTry(target: { slug: string; version: number; lookId: string } | null): SampleState {
  const [state, setState] = useState<SampleState>(IDLE);
  const key = target ? `${target.slug}@${target.version}:${target.lookId}` : '';
  useEffect(() => {
    if (!target) { setState(IDLE); return; }
    const controller = new AbortController();
    setState({ ...IDLE, status: 'loading' });
    templatesApi.tryLook(target.slug, target.version, target.lookId, controller.signal)
      .then((r) => { if (!r.superseded) setState({ status: 'ready', samples: r.samples, hash: key, error: '' }); })
      .catch((e) => {
        if (isAbort(e)) return;
        if (e instanceof ApiError && e.status === 501) setState({ ...IDLE, status: 'unavailable' });
        else setState({ ...IDLE, status: 'error', error: errorMessage(e, 'The samples could not be made.') });
      });
    return () => controller.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

function Previews({ pack, look }: { pack: LibraryPack; look: PackLook }) {
  const shown = lookPreviews(pack, look.id, KINDS);
  if (!shown.length) return null;
  return (
    <ul className="grid grid-cols-4 gap-1.5 sm:grid-cols-7" aria-label={`Previews of ${look.name}`}>
      {shown.map((p) => (
        <li key={`${p.kind}-${p.index}`} className="min-w-0">
          <img src={p.url} alt={`${look.name}: a ${kindName(p.kind).toLowerCase()} post, drawn with a sample brand`} loading="lazy" className="aspect-[4/5] w-full rounded-sm border object-cover" />
        </li>
      ))}
    </ul>
  );
}

// A look with no stored previews, drawn with the company's brand once its card is on screen (library-samples.ts).
function LiveSamples({ pack, look }: { pack: LibraryPack; look: PackLook }) {
  const ref = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(ref, true);
  const { state, retry } = useLibrarySamples({ slug: pack.slug, version: pack.version, lookId: look.id }, onScreen);
  const note = liveSamplesNote(state);
  return (
    <div ref={ref} className="flex flex-col gap-1">
      <SampleStrip state={state.status === 'idle' ? { ...state, status: 'loading' } : state.status === 'error' ? { ...state, error: '' } : state}
        kinds={KINDS.filter((k) => (look.kinds[k] ?? 0) > 0)} lookName={look.name} compact />
      {note === 'drawn' && <p className="text-[12px] text-muted-foreground">Drawn with your brand.</p>}
      {note === 'failed' && (
        <p className="inline-flex flex-wrap items-baseline gap-x-2 text-[12px] text-muted-foreground" title={state.error || undefined}>
          The samples could not be drawn.
          <Button type="button" size="sm" variant="link" className="h-auto p-0 text-[12px] max-sm:min-h-11" onClick={retry}>Try again</Button>
        </p>
      )}
    </div>
  );
}

function ImportRow({ imp, isAdmin, inUse, onUpdate }: { imp: ImportedLook; isAdmin: boolean; inUse: boolean; onUpdate?: (imp: ImportedLook) => void }) {
  const from = originText(`pack:${imp.pack.slug}@${imp.version}`, (r) => (r === `pack:${imp.pack.slug}` ? imp.pack.name : null));
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2.5">
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin ? <Link to={`/templates/advanced/${imp.slug}`} className="min-w-0 truncate text-[14px] font-semibold underline-offset-2 hover:underline">{imp.name}</Link>
            : <span className="min-w-0 truncate text-[14px] font-semibold">{imp.name}</span>}
          {inUse && <ToneBadge tone="good" dot>In use</ToneBadge>}
          {imp.edited ? <ToneBadge tone="quiet" dot>Changed since import</ToneBadge> : <ToneBadge tone="quiet" dot>As imported</ToneBadge>}
          {imp.status === 'draft' && <ToneBadge tone="warn" dot>Not checked yet</ToneBadge>}
        </div>
        <p className="text-[12.5px] text-muted-foreground">{from}</p>
        {imp.waiting > 0 && (
          <p className="text-[12.5px]">
            {imp.waiting} {imp.waiting === 1 ? 'design waits' : 'designs wait'} to be published{isAdmin ? <>: <Link className="underline" to={`/templates/advanced/${imp.slug}?tab=designs`}>review {imp.waiting === 1 ? 'it' : 'them'}</Link></> : ''}.
          </p>
        )}
        {imp.updateAvailable && !isAdmin && <p className="text-[12.5px] text-muted-foreground">Version {imp.latestVersion} is available. An owner or admin can update it.</p>}
      </div>
      {imp.updateAvailable && isAdmin && onUpdate && (
        <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" className="max-sm:min-h-11" onClick={() => onUpdate(imp)}>
          <RefreshCw aria-hidden="true" />Update to version {imp.latestVersion}
        </Button>
      )}
    </li>
  );
}

export interface LibraryViewProps {
  packs: LibraryPack[];
  imports: ImportedLook[];
  isAdmin: boolean;
  // the slug of the own look in use, if it is one (GET /api/looks/in-use): two imports of one pack look share a name
  inUseSlug?: string | null;
  trying?: string | null;
  trySamples?: SampleState;
  busy?: string;
  onTry?: (pack: LibraryPack, look: PackLook) => void;
  onImport?: (pack: LibraryPack, look: PackLook) => void;
  onUpdate?: (imp: ImportedLook) => void;
  notice?: React.ReactNode;
  // the samples of a look with no stored previews (PackLibrary: LiveSamples); without it the card says none are stored
  live?: (pack: LibraryPack, look: PackLook) => ReactNode;
}
export const lookKey = (pack: Pick<LibraryPack, 'slug' | 'version'>, look: Pick<PackLook, 'id'>) => `${pack.slug}@${pack.version}:${look.id}`;

// The tab as drawn from what was loaded (no requests of its own), so it can be tested for each role.
export function LibraryView({ packs, imports, isAdmin, inUseSlug = null, trying = null, trySamples = IDLE, busy = '', onTry, onImport, onUpdate, notice, live }: LibraryViewProps) {
  return (
    <div className="flex flex-col gap-6">
      {notice}
      {imports.length > 0 && (
        <section aria-labelledby="imports-title" className="flex flex-col gap-2">
          <h2 id="imports-title" className="text-[14px] font-semibold">Your imported looks</h2>
          <ul className="divide-y rounded-lg border">{imports.map((imp) => <ImportRow key={imp.slug} imp={imp} isAdmin={isAdmin} inUse={imp.slug === inUseSlug} onUpdate={onUpdate} />)}</ul>
        </section>
      )}

      {packs.length === 0 ? <EmptyBlock title="No template packs yet">Packs of ready-made templates are listed here once Qerr publishes them.</EmptyBlock> : packs.map((pack) => (
        <section key={pack.slug} aria-labelledby={`pack-${pack.slug}`} className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 id={`pack-${pack.slug}`} className="text-[15px] font-semibold">{pack.name}</h2>
              {pack.starter && <ToneBadge tone="info">Qerr&apos;s own looks</ToneBadge>}
              <span className="text-[12.5px] text-muted-foreground">Version {pack.version}</span>
            </div>
            {pack.description && <p className="text-[13px] text-muted-foreground">{pack.description}</p>}
          </div>
          <ul className="grid gap-3 lg:grid-cols-2">
            {pack.looks.map((look) => {
              const key = lookKey(pack, look);
              const mine = imports.filter((i) => i.pack.slug === pack.slug && i.lookId === look.id);
              const hasPreviews = lookPreviews(pack, look.id, KINDS).length > 0;
              return (
                <li key={key} className="flex min-w-0 flex-col gap-2.5 rounded-lg border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[14px] font-semibold">{look.name}</h3>
                        {mine.length > 0 && <ToneBadge tone="good" dot>Imported</ToneBadge>}
                      </div>
                      <p className="text-[12.5px] text-muted-foreground">{kindsSummary(look.kinds)}</p>
                    </div>
                    {isAdmin && (
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" aria-expanded={trying === key} disabled={!!busy} onClick={() => onTry?.(pack, look)}><Eye aria-hidden="true" />Try with my brand</Button>
                        <BusyButton size="sm" className="max-sm:min-h-11" loading={busy === key} disabled={!!busy && busy !== key} onClick={() => onImport?.(pack, look)}><Download aria-hidden="true" />Import</BusyButton>
                      </div>
                    )}
                  </div>
                  {look.description && <p className="text-[13px]">{look.description}</p>}
                  {trying === key
                    ? <SampleStrip state={trySamples} kinds={KINDS.filter((k) => (look.kinds[k] ?? 0) > 0)} lookName={look.name} compact />
                    : hasPreviews ? <Previews pack={pack} look={look} />
                      : live ? live(pack, look)
                      : <p className="text-[12px] text-muted-foreground">{isAdmin ? 'No previews are stored for this look: try it with your brand to see it.' : 'No previews are stored for this look.'}</p>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {!isAdmin && <p className="text-[12.5px] text-muted-foreground">Only an owner or admin imports or updates templates.</p>}
    </div>
  );
}

// What an update did, shown once it is done.
function UpdateOutcome({ result, from }: { result: UpdateResult; from: ImportedLook }) {
  if (result.mode === 'new') {
    return (
      <Notice tone="info" title={`Version ${from.latestVersion} was added as a new look, ${result.look.name}.`}>
        {result.reason ? `${result.reason}. ` : ''}{from.name} stays as it was. <Link className="underline" to={`/templates/advanced/${result.look.slug}`}>Open {result.look.name}</Link>
      </Notice>
    );
  }
  const waiting = waitingDesigns(result.look);
  return (
    <Notice tone="info" title={`${result.look.name} was updated to version ${from.latestVersion}.`}>
      {waiting.length
        ? <>{waiting.length} {waiting.length === 1 ? 'design waits' : 'designs wait'} to be published, and posts keep the published designs until then: {waiting.map((d) => `${kindName(d.kind)}: ${d.name}`).join('; ')}. <Link className="underline" to={`/templates/advanced/${result.look.slug}?tab=designs`}>Review and publish them</Link>.</>
        : <>No design changed. New designs, if any, were added switched off. <Link className="underline" to={`/templates/advanced/${result.look.slug}?tab=designs`}>Open the look</Link>.</>}
    </Notice>
  );
}

// The library's update wiring, as PackLibrary uses it: the Update button (onUpdate) only opens the dialog for that look; the dialog's
// confirm (onConfirm) is the one place the update is asked for, with the confirmation it makes for that look and version.
export interface UpdateFlowHost {
  open: (imp: ImportedLook | null) => void;
  done: (outcome: { result: UpdateResult; from: ImportedLook } | null) => void;
}
export function updateFlow(host: UpdateFlowHost) {
  return {
    onUpdate: (imp: ImportedLook) => { host.done(null); host.open(imp); },
    onCancel: () => host.open(null),
    // throws when the update is refused, and the dialog stays open with the reason
    onConfirm: async (imp: ImportedLook): Promise<UpdateResult> => {
      const result = await templatesApi.update(imp, confirmUpdate(imp));
      host.done({ result, from: imp });
      host.open(null);
      return result;
    },
  };
}

export function PackLibrary({ isAdmin }: { isAdmin: boolean }) {
  const packs = useLoad(() => templatesApi.packs(), []);
  const imports = useLoad(() => templatesApi.imports(), []);
  const inUse = useLoad(() => templatesApi.inUse(), []);
  const [trying, setTrying] = useState<{ slug: string; version: number; lookId: string } | null>(null);
  const trySamples = useTry(isAdmin ? trying : null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [updating, setUpdating] = useState<ImportedLook | null>(null);
  const [outcome, setOutcome] = useState<{ result: UpdateResult; from: ImportedLook } | null>(null);
  const flow = updateFlow({ open: setUpdating, done: setOutcome });

  if (packs.error || imports.error) return <ErrorBlock message={packs.error || imports.error} onRetry={() => { void packs.reload(); void imports.reload(); }} />;
  if (!packs.data || !imports.data) return <div className="flex flex-col gap-3"><Skeleton className="h-24" /><Skeleton className="h-64" /></div>;

  async function importLook(pack: LibraryPack, look: PackLook) {
    setBusy(lookKey(pack, look)); setError(''); setOutcome(null);
    try {
      const made = await templatesApi.importLook(pack.slug, pack.version, look.id);
      toast.success(`${made.name} was added to your looks as a draft.`);
      await imports.reload();
    } catch (e) { setError(errorMessage(e)); } finally { setBusy(''); }
  }

  // whether the look to update is the one in use, once that is known (while it loads or when it could not be read, the dialog says both)
  const message = updating ? updateMessage(updating, inUse.loading || inUse.error ? undefined : inUse.data?.slug === updating.slug) : null;
  const tryingKey = trying ? `${trying.slug}@${trying.version}:${trying.lookId}` : null;
  return (
    <>
      <LibraryView packs={packs.data} imports={imports.data} isAdmin={isAdmin} inUseSlug={inUse.data?.slug ?? null} trying={tryingKey} trySamples={trySamples} busy={busy}
        onTry={(p, l) => setTrying(tryingKey === lookKey(p, l) ? null : { slug: p.slug, version: p.version, lookId: l.id })}
        onImport={(p, l) => void importLook(p, l)} onUpdate={flow.onUpdate} live={(p, l) => <LiveSamples pack={p} look={l} />}
        notice={<>{outcome && <UpdateOutcome result={outcome.result} from={outcome.from} />}<FormProblem error={error} /></>} />
      {isAdmin && (
        <ConfirmAction open={!!updating} title={message?.title ?? ''} confirmLabel={message?.confirmLabel ?? 'Update'}
          message={<div className="flex flex-col gap-2">{message?.lines.map((l) => <p key={l}>{l}</p>)}</div>}
          onCancel={flow.onCancel}
          onConfirm={async () => {
            if (!updating) return;
            const result = await flow.onConfirm(updating);
            toast.success(result.mode === 'new' ? `${result.look.name} was added beside ${updating.name}.` : `${updating.name} was updated.`);
            await Promise.all([imports.reload(), inUse.reload()]);
          }} />
      )}
    </>
  );
}
