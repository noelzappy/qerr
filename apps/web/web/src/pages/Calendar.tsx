// Calendar: the occasions the company posts around. Suggested occasions for the brand's country are marked (not marked by
// default); the team adds its own (own dates, optionally yearly) and ones found on the web. Everyone reads it; owners and
// admins change it.
import { useState } from 'react';
import { CalendarPlus, Check, Pencil, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api';
import { useDocumentTitle, useLoad } from '../hooks';
import { useSession } from '../session';
import { errorMessage, fieldErrors } from '../lib/errors';
import { formatDate } from '../lib/format';
import { countryName } from '../lib/countries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { BusyButton, CheckField, ConfirmAction, EmptyBlock, ErrorBlock, FormProblem, PageHeader, RowsSkeleton, SelectField, TextAreaField, TextField, ToneBadge, Notice } from '@/components/kit';
import {
  canEdit, emptyForm, entryBody, formOf, groupByMonth, notInTheNextYear, REMARK_NOTE, validateEntry, yourMonths,
  type CalendarEntry, type EntryForm, type Suggestion,
} from './calendar/calendar-model';

interface Suggested { country: string | null; covered: boolean; suggestions: Suggestion[] }
const KINDS = ['holiday', 'observance', 'season', 'commerce'].map((k) => ({ value: k, label: k[0]!.toUpperCase() + k.slice(1) }));
const dayString = (d: Date) => d.toISOString().slice(0, 10);
const when = (start: string, end: string | null | undefined) => (end && end !== start ? `${formatDate(start)} to ${formatDate(end)}` : formatDate(start));

function EntryDialog({ origin, entry, onClose, onSaved }: { origin: 'own' | 'found'; entry: CalendarEntry | null; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<EntryForm>(entry ? formOf(entry) : emptyForm());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof EntryForm>(k: K, v: EntryForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  async function save() {
    const bad = validateEntry(form, origin);
    setErrors(bad);
    setProblem('');
    if (Object.keys(bad).length) return;
    setBusy(true);
    try {
      if (entry) {
        const { origin: _o, ...patch } = entryBody(form, origin);
        await api.patch(`/api/calendar/${entry.id}`, patch);
      } else await api.post('/api/calendar', entryBody(form, origin));
      onSaved();
    } catch (e) {
      const fields = fieldErrors(e);
      if (Object.keys(fields).length) setErrors(fields);
      setProblem(errorMessage(e));
    } finally { setBusy(false); }
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{entry ? 'Change occasion' : origin === 'own' ? 'Add your own occasion' : 'Add an occasion found on the web'}</DialogTitle>
          <DialogDescription>{origin === 'own' ? 'A date that matters to your business, once or every year.' : 'An occasion you found elsewhere. It needs its source, so people can check it.'}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <TextField label="Name" value={form.name} maxLength={80} error={errors.name} onChange={(e) => set('name', e.target.value)} />
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label="First day" type="date" value={form.startDate} error={errors.startDate} onChange={(e) => set('startDate', e.target.value)} />
            <TextField label="Last day" type="date" optional value={form.endDate} error={errors.endDate} onChange={(e) => set('endDate', e.target.value)} />
          </div>
          {origin === 'own' && <CheckField label="Repeats every year" checked={form.yearly} onCheckedChange={(v) => set('yearly', v)} />}
          {origin === 'found' && <SelectField label="Kind" value={form.kind} options={KINDS} onValueChange={(v) => set('kind', v)} error={errors.kind} />}
          {origin === 'found' && <TextField label="Source" placeholder="https://" value={form.sourceUrl} error={errors.sourceUrl} onChange={(e) => set('sourceUrl', e.target.value)} />}
          <TextField label="Days of notice" inputMode="numeric" hint="How many days before it posts about it may start." value={form.leadDays} error={errors.leadDays} onChange={(e) => set('leadDays', e.target.value)} />
          <TextAreaField label="Note" optional value={form.note} error={errors.note} onChange={(e) => set('note', e.target.value)} />
          {problem && <FormProblem error={problem} />}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <BusyButton loading={busy} onClick={() => void save()}>{entry ? 'Save' : 'Add'}</BusyButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CalendarPage() {
  useDocumentTitle('Calendar');
  const { me } = useSession();
  const editable = canEdit(me?.role);
  const now = new Date();
  const from = dayString(now);
  const to = dayString(new Date(now.getTime() + 365 * 86_400_000));
  const entries = useLoad(() => api.get<{ entries: CalendarEntry[] }>(`/api/calendar?from=${from}&to=${to}`).then((r) => r.entries), []);
  const suggested = useLoad(() => api.get<Suggested>(`/api/calendar/suggestions?from=${from}&to=${to}`), []);
  const [dialog, setDialog] = useState<{ origin: 'own' | 'found'; entry: CalendarEntry | null } | null>(null);
  const [removing, setRemoving] = useState<CalendarEntry | null>(null);
  const [problem, setProblem] = useState('');
  const [conflict, setConflict] = useState('');
  const [busyId, setBusyId] = useState('');

  const reload = () => { void entries.reload(); void suggested.reload(); };
  async function toggle(s: Suggestion) {
    setBusyId(s.catalogueId); setProblem('');
    try {
      if (s.marked && s.entryId) await api.delete(`/api/calendar/${s.entryId}`);
      else await api.post('/api/calendar/mark', { catalogueId: s.catalogueId });
      reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setConflict(e.message); else setProblem(errorMessage(e));
    } finally { setBusyId(''); }
  }
  async function remove(entry: CalendarEntry) {
    try { await api.delete(`/api/calendar/${entry.id}`); } catch (e) {
      if (e instanceof ApiError && e.status === 409) { setConflict(e.message); setRemoving(null); return; }
      throw e;
    }
    setRemoving(null);
    reload();
  }

  const months = yourMonths(entries.data ?? []);
  const undated = notInTheNextYear(entries.data ?? []);
  const sMonths = groupByMonth(suggested.data?.suggestions ?? [], (s) => s.date, (s) => s.name);
  const country = suggested.data?.country ?? null;

  const entryActions = (entry: CalendarEntry) => (
    <div className="flex items-center gap-2">
      <ToneBadge tone="quiet">{entry.origin === 'own' ? (entry.yearly ? 'Yearly' : 'Own') : entry.origin === 'found' ? 'Found' : 'Marked'}</ToneBadge>
      {editable && entry.origin !== 'catalogue' && <Button type="button" size="icon" variant="ghost" aria-label={`Change ${entry.name}`} onClick={() => setDialog({ origin: entry.origin as 'own' | 'found', entry })}><Pencil aria-hidden="true" /></Button>}
      {editable && <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${entry.name}`} onClick={() => setRemoving(entry)}><Trash2 aria-hidden="true" /></Button>}
    </div>
  );

  return (
    <div className="flex flex-col gap-6 pb-10">
      <PageHeader
        title="Calendar"
        description="The occasions your posts can be built around, for the next year."
        actions={editable ? (
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => setDialog({ origin: 'found', entry: null })}>Add found occasion</Button>
            <Button type="button" onClick={() => setDialog({ origin: 'own', entry: null })}><CalendarPlus aria-hidden="true" /> Add your own</Button>
          </div>
        ) : undefined}
      />
      {conflict && (
        <Notice tone="warn" title="That could not be done" actions={<Button type="button" variant="outline" onClick={() => { setConflict(''); reload(); }}>Reload the calendar</Button>}>
          {conflict.replace(/[.\s]+$/, '')}. Reload to see the calendar as it is now.
        </Notice>
      )}
      {problem && <Notice tone="bad">{problem}</Notice>}
      {!editable && <Notice>Owners and admins change the calendar. You can read it here.</Notice>}

      <section className="flex flex-col gap-3" aria-labelledby="own-title">
        <h2 id="own-title" className="text-sm font-semibold">Your occasions</h2>
        {entries.loading && !entries.data ? <RowsSkeleton shape="lines" /> : entries.error ? <ErrorBlock message={entries.error} onRetry={() => void entries.reload()} /> : months.length === 0 && undated.length === 0 ? (
          <EmptyBlock title="No occasions of your own yet">Mark a suggested occasion below, or add a date that matters to your business.</EmptyBlock>
        ) : <>{months.map((m) => (
          <div key={m.key} className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold uppercase text-muted-foreground">{m.label}</h3>
            <ul className="divide-y rounded-md border">
              {m.items.map((d) => (
                <li key={`${d.entry.id}-${d.start}`} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="font-medium">{d.entry.name}</div>
                    <div className="text-sm text-muted-foreground">{when(d.start, d.end)}{d.entry.country ? ` · ${countryName(d.entry.country)}` : ''}</div>
                  </div>
                  {entryActions(d.entry)}
                </li>
              ))}
            </ul>
          </div>
        ))}
        {undated.length > 0 && (
          <div className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold uppercase text-muted-foreground">Not in the next year</h3>
            <ul className="divide-y rounded-md border">
              {undated.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="font-medium">{entry.name}</div>
                    <div className="text-sm text-muted-foreground">{entry.startDate ? when(entry.startDate, entry.endDate) : 'No date in the next year'}{entry.country ? ` · ${countryName(entry.country)}` : ''}</div>
                  </div>
                  {entryActions(entry)}
                </li>
              ))}
            </ul>
          </div>
        )}</>}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="sugg-title">
        <h2 id="sugg-title" className="text-sm font-semibold">Suggested for {country ? countryName(country) : 'your country'}</h2>
        <p className="text-sm text-muted-foreground">Nothing here is marked until you mark it. {REMARK_NOTE}</p>
        {suggested.loading && !suggested.data ? <RowsSkeleton shape="lines" /> : suggested.error ? <ErrorBlock message={suggested.error} onRetry={() => void suggested.reload()} /> : !country ? (
          <EmptyBlock title="No country set">Set your brand's country in Settings, Brand and look to see its holidays and observances.</EmptyBlock>
        ) : !suggested.data?.covered ? (
          <EmptyBlock title="No suggestions for this country yet">The calendar has no occasions for {countryName(country)}. Add your own above.</EmptyBlock>
        ) : sMonths.map((m) => (
          <div key={m.key} className="flex flex-col gap-1">
            <h3 className="text-xs font-semibold uppercase text-muted-foreground">{m.label}</h3>
            <ul className="divide-y rounded-md border">
              {m.items.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="font-medium">{s.name}</div>
                    <div className="text-sm text-muted-foreground">{when(s.date, s.end)} · {s.kind}</div>
                  </div>
                  {s.marked && <ToneBadge tone="good" dot><Check className="size-3" aria-hidden="true" /> Marked</ToneBadge>}
                  {editable && <BusyButton variant={s.marked ? 'outline' : 'default'} loading={busyId === s.catalogueId} onClick={() => void toggle(s)}>{s.marked ? 'Unmark' : 'Mark'}</BusyButton>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>

      {dialog && <EntryDialog origin={dialog.origin} entry={dialog.entry} onClose={() => setDialog(null)} onSaved={() => { setDialog(null); reload(); }} />}
      <ConfirmAction
        open={!!removing} title="Remove this occasion?" confirmLabel="Remove" danger
        message={removing ? `"${removing.name}" leaves the calendar and every usage rule that names it. Posts built around it lose the link.` : ''}
        onConfirm={() => removing && remove(removing)} onCancel={() => setRemoving(null)}
      />
    </div>
  );
}
