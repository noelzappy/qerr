// Step 5, Occasions: the dates posts are planned around. The calendar's occasions for the brand's country in the year ahead are suggested
// (GET /api/calendar/suggestions, from the AI library's occasionsFor, no AI call), none marked until the person adds one
// (POST /api/calendar/mark; taking it off again is DELETE /api/calendar/:id); the brand's own dates are added with POST /api/calendar.
// Everything stays editable on the Calendar page. It can wait.
import { useMemo, useState } from 'react';
import { CalendarPlus, Check, Plus } from 'lucide-react';
import { api, ApiError } from '../../api';
import { useLoad } from '../../hooks';
import { errorMessage } from '../../lib/errors';
import { formatDate } from '../../lib/format';
import { countryName } from '../../lib/countries';
import { BusyButton, CheckField, ErrorBlock, FormProblem, TextField } from '@/components/kit';
import { Skeleton } from '@/components/ui/skeleton';
import { emptyForm, entryBody, validateEntry, type CalendarEntry, type Suggestion } from '../calendar/calendar-model';
import { occasionWindow } from './flow';
import { StepActions, StepHeader, type StepProps } from './parts';

interface Suggested { country: string | null; covered: boolean; suggestions: Suggestion[] }

export function StepOccasions({ status, reload, mark, next }: StepProps) {
  const win = useMemo(() => occasionWindow(new Date()), []);
  const suggested = useLoad(() => api.get<Suggested>(`/api/calendar/suggestions?from=${win.from}&to=${win.to}`), [win]);
  const entries = useLoad(() => api.get<{ entries: CalendarEntry[] }>(`/api/calendar?from=${win.from}&to=${win.to}`).then((r) => r.entries), [win]);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [form, setForm] = useState(emptyForm());
  const [fields, setFields] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = async () => { await Promise.all([suggested.reload(), entries.reload()]); await reload(); };

  async function toggle(s: Suggestion) {
    setBusyId(s.catalogueId); setError('');
    try {
      if (s.marked && s.entryId) await api.delete(`/api/calendar/${s.entryId}`);
      else await api.post('/api/calendar/mark', { catalogueId: s.catalogueId });
      await refresh();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 409 ? e.message : errorMessage(e));
    } finally { setBusyId(''); }
  }

  async function addOwn() {
    const problems = validateEntry(form, 'own');
    setFields(problems);
    if (Object.keys(problems).length) return;
    setAdding(true); setError('');
    try {
      await api.post('/api/calendar', entryBody(form, 'own'));
      setForm(emptyForm());
      await refresh();
    } catch (e) { setError(errorMessage(e)); } finally { setAdding(false); }
  }

  async function proceed() { setBusy(true); try { await reload(); next(); } finally { setBusy(false); } }
  async function skip() { setBusy(true); try { await mark('occasions', 'skipped'); next(); } finally { setBusy(false); } }

  const own = (entries.data ?? []).filter((e) => e.origin !== 'catalogue');
  const s = suggested.data;

  return (
    <div className="flex flex-col gap-5">
      <StepHeader title="Occasions">The dates the AI plans posts around. Add the ones your brand marks; nothing is added until you choose it.</StepHeader>

      <section aria-labelledby="suggested-title" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="suggested-title" className="text-[14px] font-semibold">Suggested for the year ahead</h2>
          {s?.country && <span className="text-[12.5px] text-muted-foreground">{countryName(s.country)}</span>}
        </div>
        {suggested.error ? <ErrorBlock message={suggested.error} onRetry={() => void suggested.reload()} />
          : !s ? <Skeleton className="h-40" />
          : !s.suggestions.length ? (
            <p className="text-[13px] text-muted-foreground">{s.country ? 'No occasions are known for your country yet. Add your own below.' : 'Set your brand\'s country on the brand step to see its holidays here. You can add your own dates below.'}</p>
          ) : (
            <ul className="max-h-80 divide-y overflow-y-auto rounded-md border" aria-label="Suggested occasions">
              {s.suggestions.map((o) => (
                <li key={o.id} className="flex items-center gap-3 px-3 py-1.5 text-[13px]">
                  <div className="min-w-0 flex-1">
                    <span className="font-medium">{o.name}</span>
                    <span className="text-muted-foreground"> · {formatDate(o.date)}{o.end && o.end !== o.date ? ` to ${formatDate(o.end)}` : ''}</span>
                  </div>
                  <BusyButton size="sm" variant={o.marked ? 'secondary' : 'outline'} className="max-sm:min-h-11" loading={busyId === o.catalogueId} disabled={!!busyId && busyId !== o.catalogueId}
                    aria-pressed={o.marked} aria-label={o.marked ? `${o.name}: added. Take it off` : `Add ${o.name}`} onClick={() => void toggle(o)}>
                    {o.marked ? <><Check aria-hidden="true" />Added</> : <><Plus aria-hidden="true" />Add</>}
                  </BusyButton>
                </li>
              ))}
            </ul>
          )}
      </section>

      <section aria-labelledby="own-title" className="flex flex-col gap-3 border-t pt-4">
        <h2 id="own-title" className="text-[14px] font-semibold">Your own dates</h2>
        {own.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Your own dates">
            {own.map((e) => <li key={e.id} className="rounded-full border px-2.5 py-0.5 text-[12.5px]">{e.name}{e.startDate ? ` · ${formatDate(e.startDate)}` : ''}{e.yearly ? ', every year' : ''}</li>)}
          </ul>
        )}
        <div className="grid gap-3 sm:grid-cols-[1fr_11rem]">
          <TextField label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={fields.name} maxLength={80} placeholder="Our birthday" />
          <TextField label="Date" type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} error={fields.startDate} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <CheckField label="Every year" checked={form.yearly} onCheckedChange={(v) => setForm({ ...form, yearly: v })} />
          <BusyButton type="button" variant="outline" size="sm" className="max-sm:min-h-11" loading={adding} onClick={() => void addOwn()}><CalendarPlus aria-hidden="true" />Add the date</BusyButton>
        </div>
      </section>

      <FormProblem error={error} />
      <StepActions step="occasions" busy={busy} onSkip={status.steps.occasions.done ? undefined : () => void skip()}
        primary={status.steps.occasions.done ? undefined : <></>} onPrimary={() => void proceed()} />
    </div>
  );
}
