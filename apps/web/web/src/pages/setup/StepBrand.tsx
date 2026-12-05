// Step 2, Your brand: the name and the website first. With an AI key the rest is offered from the website ("Fill in from your
// website"); without one, the website's colours are read with no AI call (POST /api/suggest/site-colours). The time zone and the
// language come from the browser, and the country from the time zone (marked as filled in); all stay one "Change" away. Saved with
// PUT /api/settings/brand (the first save makes the brand; see brandSettingsFor in flow.ts for what it keeps from the example brand).
// Once the brand is saved, the logo and the colours by role are part of the same step (LogoColours): the logo saves as it is uploaded,
// the colours with the words.
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Palette, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '../../api';
import { useLoad } from '../../hooks';
import { useAppInfo } from '../../app-info';
import { useSession } from '../../session';
import { errorMessage, fieldErrors } from '../../lib/errors';
import { BusyButton, ErrorBlock, FilledTag, FormProblem, SelectField, TextAreaField, TextField } from '@/components/kit';
import { countryName, countryOptions } from '../../lib/countries';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import type { BrandView } from '../settings/brand-types';
import type { Colours } from '@/lib/logo-colours';
import {
  applySuggestion, brandSettingsFor, clearDraft, countryFromZone, detectZone, withZone, draftFromSettings, emptyDraft, languageFor, LANGUAGES, loadDraft, loadSiteColours, readSiteColours,
  readSuggestion, saveDraft, saveSiteColours, scopedStore, sessionStore, typeInDraft, websiteHelp, type BrandDraft,
} from './flow';
import { LogoColours, Swatch } from './LogoColours';
import { StepActions, StepHeader, SuggestedNote, type StepProps } from './parts';
import { TimeZonePicker } from '@/components/kit/time-zone-picker';

const COUNTRIES = countryOptions();

// Whether this server has the suggestion route at all (another part of the app adds it); once it answers "not here", the button
// stays hidden for the rest of the visit.
let suggestMissing = false;

export function StepBrand({ status, reload, next }: StepProps) {
  const view = useLoad(() => api.get<BrandView>('/api/settings/brand'), []);
  const appInfo = useAppInfo();
  const { me } = useSession();
  // This person's typing for this company only: another company's draft never fills this form.
  const userId = me?.id;
  const companyId = me?.active?.id;
  const store = useMemo(() => scopedStore(sessionStore(), userId && companyId ? { id: userId, active: { id: companyId } } : null), [userId, companyId]);
  const [d, setD] = useState<BrandDraft | null>(null);
  const [changing, setChanging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [hideSuggest, setHideSuggest] = useState(suggestMissing);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [reading, setReading] = useState(false);
  // the brand's colours by role as picked on this step (saved with the words); null until the brand is loaded
  const [colours, setColours] = useState<Colours | null>(null);

  // The typing of an earlier visit comes back first; else the saved brand's words; else an empty form with the browser's zone.
  useEffect(() => {
    if (!view.data || d) return;
    setD(loadDraft(store) ?? (view.data.saved ? draftFromSettings(view.data.settings) : emptyDraft(detectZone(), languageFor(navigator.language))));
  }, [view.data, d, store]);
  useEffect(() => { if (d) saveDraft(store, d); }, [d, store]);
  useEffect(() => { if (view.data && !colours) setColours({ ...view.data.settings.colours }); }, [view.data, colours]);

  if (view.error) return <ErrorBlock message={view.error} onRetry={() => void view.reload()} />;
  if (!view.data || !d || !colours) return <div className="flex flex-col gap-3"><Skeleton className="h-7 w-48" /><Skeleton className="h-48" /></div>;
  const v = view.data;
  const type = (k: Parameters<typeof typeInDraft>[1]) => (e: { target: { value: string } }) => setD((cur) => (cur ? typeInDraft(cur, k, e.target.value) : cur));
  const help = websiteHelp(status);
  const canSuggest = help === 'suggest' && !hideSuggest;
  const site = [...new Set([...d.colours, ...loadSiteColours(store)])];
  const coloursChanged = (Object.keys(colours) as Array<keyof Colours>).some((k) => colours[k].toLowerCase() !== v.settings.colours[k].toLowerCase());

  // No AI key: the colours the home page names, read on the server with the safe page reader and no model.
  async function readColours() {
    if (!d) return;
    if (!d.website.trim()) { setFields({ website: 'Enter the website first' }); return; }
    setReading(true); setError('');
    try {
      const found = readSiteColours(await api.post<unknown>('/api/suggest/site-colours', { website: d.website.trim() }));
      setD({ ...d, colours: found });
      saveSiteColours(store, found);
      toast.success(found.length ? `Found ${found.length} ${found.length === 1 ? 'colour' : 'colours'} on your website` : 'Your website names no colours we could use. Pick them from your logo instead.');
    } catch (err) {
      setError(errorMessage(err, 'The website could not be read. Pick your colours from your logo instead.'));
    } finally {
      setReading(false);
    }
  }

  async function suggest() {
    if (!d) return;
    if (!d.website.trim()) { setFields({ website: 'Enter the website first' }); return; }
    setSuggesting(true); setError('');
    try {
      const raw = await api.post<unknown>('/api/suggest/brand-from-site', { website: d.website.trim(), name: d.name.trim() });
      const { draft, filled } = applySuggestion(d, readSuggestion(raw));
      setD(draft);
      saveSiteColours(store, draft.colours);
      toast.success(filled.length ? 'Filled in from your website' : 'Nothing new to fill in: your own words are kept');
    } catch (err) {
      // No such route on this server, or the AI is not set up after all: the button goes, and the form works as before.
      if (err instanceof ApiError && [404, 405, 501].includes(err.status)) { suggestMissing = true; setHideSuggest(true); }
      else setError(errorMessage(err, 'The website could not be read. Fill in the rest yourself.'));
    } finally {
      setSuggesting(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!d) return;
    const problems: Record<string, string> = {};
    if (!d.name.trim()) problems.name = 'Give the brand a name';
    if (!d.website.trim()) problems.website = 'Give the website people should visit';
    if (!d.tagline.trim()) problems.tagline = 'Give a short tagline';
    setFields(problems);
    if (Object.keys(problems).length) return;
    setSaving(true); setError('');
    const first = !v.saved;
    try {
      const saved = await api.put<BrandView>('/api/settings/brand', { ...brandSettingsFor(v.settings, d, first), ...(coloursChanged ? { colours } : {}) });
      view.setData(saved);
      saveSiteColours(store, d.colours);
      clearDraft(store);
      setD(draftFromSettings(saved.settings));
      appInfo.reload();
      await reload();
      // The first save makes the brand: the logo and the colours can be added now, on the same screen.
      if (first) toast.success('Saved. Now add your logo and choose your colours.');
      else next();
    } catch (err) {
      setFields(fieldErrors(err));
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="flex flex-col gap-5" onSubmit={(e) => void save(e)} noValidate>
      <StepHeader title="Your brand">The name and website go on every post.</StepHeader>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="Brand name" value={d.name} onChange={type('name')} error={fields.name} maxLength={80} required autoFocus autoComplete="organization" />
          <TextField label="Website" value={d.website} onChange={type('website')} error={fields.website} maxLength={120} required placeholder="example.com" inputMode="url" autoComplete="url" />
        </div>
        {canSuggest && (
          <div>
            <BusyButton type="button" variant="outline" size="sm" className="max-sm:min-h-11" loading={suggesting} onClick={() => void suggest()} disabled={!d.website.trim()}>
              <Sparkles aria-hidden="true" />Fill in from your website
            </BusyButton>
          </div>
        )}
        {help === 'colours' && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <BusyButton type="button" variant="outline" size="sm" className="max-sm:min-h-11" loading={reading} onClick={() => void readColours()} disabled={!d.website.trim()}>
                <Palette aria-hidden="true" />Read colours from your website
              </BusyButton>
              <span className="text-[12.5px] text-muted-foreground">With an AI key, the AI could fill in the rest from your website too.</span>
            </div>
            {!v.saved && d.colours.length > 0 && (
              <div className="flex flex-wrap items-center gap-2" aria-label="Colours found on your website">
                {d.colours.map((c) => <Swatch key={c} colour={c} label={`${c}, found on your website`} />)}
                <span className="text-[12.5px] text-muted-foreground">You choose which goes where once the brand is saved.</span>
              </div>
            )}
          </div>
        )}
        <div className="flex flex-col gap-1">
          <TextField label="Tagline" value={d.tagline} onChange={type('tagline')} error={fields.tagline} maxLength={160} required placeholder="Bread from the hill, every morning" />
          {d.suggested.includes('tagline') && <SuggestedNote />}
        </div>
        <div className="flex flex-col gap-1">
          <TextField label="What the brand does" optional hint="One line. The AI reads it when it writes posts." value={d.descriptor} onChange={type('descriptor')} error={fields.descriptor} maxLength={200} />
          {d.suggested.includes('descriptor') && <SuggestedNote />}
        </div>
        {(d.voice || d.suggested.includes('voice')) && (
          <div className="flex flex-col gap-1">
            <TextAreaField label="How the brand sounds" optional hint="The AI writes in this voice." value={d.voice} onChange={type('voice')} error={fields.voice} rows={3} maxLength={4000} />
            {d.suggested.includes('voice') && <SuggestedNote />}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3 border-t pt-4">
        {!changing ? (
          <p className="flex flex-wrap items-center gap-x-2 text-[13px]">
            <span>
              Posts are planned in <span className="font-medium">{d.timezone.replace(/_/g, ' ')}</span> time and written in <span className="font-medium">{d.language}</span>
              {d.country ? <>, with the holidays of <span className="font-medium">{countryName(d.country)}</span>{countryFromZone(d) && <FilledTag>From the time zone</FilledTag>}</> : <>; no country is set, so drafts get no local holidays</>}.
            </span>
            <Button type="button" variant="link" size="sm" className="h-auto p-0 max-sm:min-h-11" onClick={() => setChanging(true)}>Change</Button>
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <TimeZonePicker label="Time zone" value={d.timezone} onChange={(z) => setD(withZone(d, z))} error={fields.timezone} />
            <SelectField
              label={<>Country{countryFromZone(d) && <FilledTag>From the time zone</FilledTag>}</>} optional hint="Drafts are offered its holidays and observances"
              value={d.country} onValueChange={(c) => setD({ ...d, country: c })} options={COUNTRIES} placeholder="Choose a country" error={fields.country}
            />
            <SelectField label="Language of the posts" value={d.language} onValueChange={(l) => setD({ ...d, language: l })} options={(LANGUAGES.includes(d.language) ? LANGUAGES : [d.language, ...LANGUAGES]).map((l) => ({ value: l, label: l }))} error={fields.language} />
          </div>
        )}
      </div>

      {v.saved && <LogoColours view={v} onView={(nv) => view.setData(nv)} site={site} colours={colours} onColours={setColours} onUploaded={async () => { await reload(); }} />}

      <FormProblem error={error} />
      <StepActions step="brand" busy={saving} form={undefined} primary={<BusyButton type="submit" className="max-sm:min-h-11" loading={saving}>{v.saved ? 'Continue' : 'Save the brand'}</BusyButton>} />
    </form>
  );
}
