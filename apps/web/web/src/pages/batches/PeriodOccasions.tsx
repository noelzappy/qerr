// "This period": the occasions of the dates picked in Draft with AI, as chips (period-occasions.ts has the rules). They come from the
// company's calendar through GET /api/batches/ai-draft/occasions: its marked entries (ticked; a drafted post may name one) and the calendar's
// other occasions for the brand's country (suggestions an owner or admin marks to use). "Look for events this month" (with a search key)
// asks POST /api/batches/ai-draft/occasions/web, which runs an AI call and adds its finds unticked, marked "from the web"; an owner or admin
// adds one to the calendar.
import { useEffect, useId, useState } from 'react';
import { CalendarPlus, Globe, X } from 'lucide-react';
import { api } from '../../api';
import { BusyButton, Hint } from '@/components/kit';
import { cn } from '@/lib/utils';
import { errorMessage } from '../../lib/errors';
import { countryName } from '../../lib/countries';
import { isCompanyAdmin } from '../../lib/company';
import { useSession } from '../../session';
import {
  addWeb, chipDate, foundEntryBody, mergePeriod, onCalendar, removeChip, toggle,
  type CalendarEntry, type OccasionChip, type PeriodOccasion, type WebOccasion,
} from './period-occasions';

const KIND_WORD: Record<OccasionChip['kind'], string> = { holiday: 'Public holiday', observance: 'Observance', season: 'Season', commerce: 'Shopping and money', own: 'Your own' };

export function PeriodOccasions({ period, search, chips, onChange }: {
  period: { from: string; to: string }; search: boolean; chips: OccasionChip[]; onChange: (next: OccasionChip[] | ((cur: OccasionChip[]) => OccasionChip[])) => void;
}) {
  const id = useId();
  const { me } = useSession();
  const canMark = isCompanyAdmin(me?.role);
  const [country, setCountry] = useState<string | null | undefined>(undefined);
  const [loadError, setLoadError] = useState('');
  const [looking, setLooking] = useState(false);
  const [webNote, setWebNote] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  const [addError, setAddError] = useState('');

  useEffect(() => {
    if (!period.from || !period.to || period.to < period.from) return;
    let current = true;
    setLoadError('');
    api.get<{ country: string | null; occasions: PeriodOccasion[] }>(`/api/batches/ai-draft/occasions?from=${period.from}&to=${period.to}`)
      .then((r) => { if (!current) return; setCountry(r.country); onChange((cur) => mergePeriod(cur, r.occasions, period)); })
      .catch((e) => { if (current) setLoadError(errorMessage(e, 'The occasions could not be loaded.')); });
    return () => { current = false; };
    // (onChange is the parent's state setter, which never changes)
  }, [period.from, period.to]);

  async function lookOnWeb() {
    setLooking(true); setWebNote('');
    try {
      const r = await api.post<{ occasions: WebOccasion[] }>('/api/batches/ai-draft/occasions/web', { periodStart: period.from, periodEnd: period.to, known: chips.map((c) => c.name).slice(0, 60) });
      const next = addWeb(chips, r.occasions);
      onChange(next);
      setWebNote(next.length > chips.length ? `${next.length - chips.length} found on the web. Tick the ones to use, and check their sources.` : 'Nothing new was found on the web.');
    } catch (e) {
      setWebNote(errorMessage(e, 'The search did not work.'));
    } finally {
      setLooking(false);
    }
  }

  // Marks a suggestion, or adds a web find, on the company's calendar: it then becomes one of its entries, ticked.
  async function addToCalendar(c: OccasionChip) {
    setAdding(c.key); setAddError('');
    try {
      const r = c.origin === 'suggestion'
        ? await api.post<{ entry: CalendarEntry }>('/api/calendar/mark', { catalogueId: c.catalogueId })
        : await api.post<{ entry: CalendarEntry }>('/api/calendar', foundEntryBody(c));
      onChange((cur) => onCalendar(cur, c.key, r.entry, period));
    } catch (e) {
      setAddError(errorMessage(e, `"${c.name}" could not be added to the calendar.`));
    } finally {
      setAdding(null);
    }
  }

  return (
    <fieldset className="flex min-w-0 flex-col gap-2" aria-describedby={`${id}-hint`}>
      <legend className="mb-1 flex items-center gap-1 text-sm font-medium">
        <span>This period</span>
        <Hint about="This period">The AI plans posts around the ticked occasions of your calendar where they fit the brand, on the right dates, and a post can name the one it is for. Occasions found on the web and ticked are context only. It never claims the brand does something for an occasion unless a fact says so.</Hint>
      </legend>
      <p id={`${id}-hint`} className="text-[12.5px] text-muted-foreground">
        {country === undefined ? 'Loading the occasions…' : <>Your calendar's occasions are ticked. {country ? <>Other holidays and observances in {countryName(country)}</> : <>Other worldwide occasions (no country is set for the brand, in Settings, Brand and look)</>} are used once they are on the calendar{canMark ? '' : ': an owner or admin adds them'}.</>}
      </p>
      {loadError && <p className="text-[12.5px] font-medium text-destructive" role="alert">{loadError}</p>}
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Occasions">
        {chips.map((c) => {
          const suggestion = c.origin === 'suggestion';
          const addable = canMark && (suggestion || c.origin === 'web');
          return (
            <li key={c.key} className="flex">
              <label
                title={[c.note, c.source ? `Source: ${c.source}` : ''].filter(Boolean).join('\n') || undefined}
                className={cn(
                  'inline-flex min-h-11 items-center gap-1.5 border px-2.5 text-[13px] transition-colors sm:min-h-8',
                  c.origin === 'calendar' ? 'rounded-md' : 'rounded-l-md',
                  suggestion ? 'cursor-default border-dashed text-muted-foreground' : 'cursor-pointer has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
                  c.ticked ? 'border-primary bg-primary text-primary-foreground' : !suggestion && 'bg-transparent hover:bg-accent',
                  suggestion && !addable && 'rounded-md',
                )}
              >
                {!suggestion && <input type="checkbox" className="sr-only" checked={c.ticked} onChange={() => onChange(toggle(chips, c.key))} />}
                <span className="font-medium">{c.name}</span>
                {c.date && <span className={cn('tabular-nums', c.ticked ? 'opacity-80' : 'text-muted-foreground')}>{chipDate(c)}</span>}
                {c.origin === 'web' && <span className={cn('inline-flex items-center gap-0.5 text-[11px]', c.ticked ? 'opacity-80' : 'text-muted-foreground')}><Globe className="size-3" aria-hidden="true" />from the web</span>}
                {suggestion && <span className="text-[11px]">not on your calendar</span>}
                <span className="sr-only">{`, ${KIND_WORD[c.kind]}`}{c.note ? `. ${c.note}` : ''}</span>
              </label>
              {addable && (
                <button type="button" aria-label={`Add ${c.name} to the calendar`} title="Add to the calendar" disabled={adding !== null} onClick={() => void addToCalendar(c)}
                  className={cn('inline-flex min-h-11 w-8 items-center justify-center border border-l-0 text-muted-foreground hover:bg-accent disabled:opacity-50 sm:min-h-8', suggestion ? 'rounded-r-md border-dashed' : '', c.ticked && 'border-primary')}
                >
                  <CalendarPlus className="size-3.5" aria-hidden="true" />
                </button>
              )}
              {c.origin === 'web' && (
                <button type="button" aria-label={`Remove ${c.name}`} onClick={() => onChange(removeChip(chips, c.key))}
                  className={cn('inline-flex min-h-11 w-8 items-center justify-center rounded-r-md border border-l-0 text-muted-foreground hover:bg-accent sm:min-h-8', c.ticked && 'border-primary')}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {addError && <p className="text-[12.5px] font-medium text-destructive" role="alert">{addError}</p>}
      {search && (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <BusyButton type="button" variant="outline" size="sm" className="max-sm:min-h-11" loading={looking} disabled={!country} onClick={() => void lookOnWeb()}>
              <Globe aria-hidden="true" />Look for events this month
            </BusyButton>
          </div>
          <p className="text-[12.5px] text-muted-foreground" role="status">{webNote || 'The web search uses the AI and counts towards the monthly budget.'}</p>
        </div>
      )}
    </fieldset>
  );
}
