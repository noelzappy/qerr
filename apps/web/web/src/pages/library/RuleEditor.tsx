// "How it may be used": a usage rule of a fact, a picture or a template, edited by owners and admins and shown read-only to
// everyone else. Shared by the fact page, the picture page and (Task 11) the template editor; pure form logic is in rule-form.ts.
//
// <RuleEditor target rule canEdit onSave entries? />
//   target   'fact' | 'picture' | 'template' (a template also has "most in one batch")
//   rule     the stored rule (null: the item has none; the form then starts from the defaults)
//   canEdit  owners and admins; false shows the rule as sentences only
//   onSave   (body) => Promise<void>: sends the body to the rule route (PATCH /api/vault/:id/rule, or the composition's) and lets
//            the page adopt the answer. A thrown ApiError with details [{ path, message }] shows each message next to its field.
//   entries  the company's calendar entries; left out, they are loaded from GET /api/calendar when the rule needs them
// Saved rules take effect on the next check: posts already approved are not changed here.
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@/api';
import { BusyButton, Notice, TextField } from '@/components/kit';
import { useLoad } from '@/hooks';
import { errorMessage, fieldErrors } from '@/lib/errors';
import { networkLabel } from '@/lib/labels';
import { ChoiceRow } from '../batches/editor/ChoiceRow';
import { NETWORKS } from '../batches/labels';
import { describeRule, fromForm, OCCASION_KIND_CHOICES, sameRule, toForm, WHEN_CHOICES, type RuleForm, type RuleTarget, type RuleWhen, type UsageRuleBody } from './rule-form';

export interface CalendarChoice { id: string; name: string; kind?: string; occurrences?: Array<{ start: string }> }

/** The company's calendar entries (GET /api/calendar), loaded only while `enabled`. */
export function useCalendarEntries(enabled: boolean): { entries: CalendarChoice[]; loading: boolean; error: string } {
  const state = useLoad(() => (enabled ? api.get<{ entries: CalendarChoice[] }>('/api/calendar').then((r) => r.entries) : Promise.resolve([] as CalendarChoice[])), [enabled]);
  return { entries: state.data ?? [], loading: enabled && state.loading, error: enabled ? state.error : '' };
}

const WORDS: Record<RuleTarget, string> = { fact: 'fact', picture: 'picture', template: 'template' };

export function RuleEditor({ target, rule, canEdit, onSave, entries: given, title = 'How it may be used' }: {
  target: RuleTarget; rule: UsageRuleBody | null; canEdit: boolean; onSave: (body: Record<string, unknown>) => Promise<void>; entries?: CalendarChoice[]; title?: string;
}) {
  const stored = toForm(rule, target);
  const [form, setForm] = useState<RuleForm>(stored);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Start again from the stored rule whenever a fresh copy arrives (saved, or another person changed it).
  const key = JSON.stringify(stored);
  const [seen, setSeen] = useState(key);
  if (seen !== key) { setSeen(key); setForm(stored); setFields({}); setError(''); }

  const needsEntries = (canEdit ? form.when : rule?.when) === 'occasions';
  const loaded = useCalendarEntries(given === undefined && needsEntries);
  const entries = given ?? loaded.entries;
  const dirty = !sameRule(form, stored);
  const set = <K extends keyof RuleForm>(k: K, v: RuleForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function save() {
    setBusy(true); setError(''); setFields({});
    try { await onSave(fromForm(form, target)); } catch (err) {
      const f = fieldErrors(err);
      setFields(f);
      setError(Object.keys(f).length ? 'Check the highlighted fields and try again.' : errorMessage(err));
    } finally { setBusy(false); }
  }

  if (!canEdit) {
    return (
      <section className="flex flex-col gap-2" aria-label={title}>
        <h2 className="text-[13.5px] font-semibold">{title}</h2>
        <ul className="list-disc space-y-0.5 pl-[18px] text-[13px]">{describeRule(rule, target, entries).map((l) => <li key={l}>{l}</li>)}</ul>
        <p className="text-[12.5px] text-muted-foreground">Only an owner or admin changes this.</p>
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <h2 className="text-[13.5px] font-semibold">{title}</h2>
      <RuleFields target={target} form={form} set={set} fields={fields} busy={busy} entries={entries} calendarNote={loaded.loading ? 'Loading your calendar' : loaded.error} />
      {error && <Notice tone="bad">{error}</Notice>}
      <div>
        <BusyButton type="button" variant="outline" loading={busy} disabled={!dirty} onClick={() => void save()}>Save how it may be used</BusyButton>
      </div>
    </section>
  );
}

/** The fields of a rule, each server problem under its field (`fields` maps a rule key to its message; '' is the whole rule). */
export function RuleFields({ target, form, set, fields, busy = false, entries, calendarNote = '' }: {
  target: RuleTarget; form: RuleForm; set: <K extends keyof RuleForm>(k: K, v: RuleForm[K]) => void; fields: Record<string, string>; busy?: boolean; entries: CalendarChoice[]; calendarNote?: string;
}) {
  const err = (k: string): ReactNode => (fields[k] ? <p className="text-[12.5px] font-medium text-destructive" role="alert">{fields[k]}</p> : null);
  return (
    <>
      <ChoiceRow<RuleWhen> legend="When" choices={WHEN_CHOICES} value={form.when} onChange={(v) => set('when', v as RuleWhen)} disabled={busy} />
      {err('when')}
      {form.when === 'window' && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="From" type="date" optional value={form.windowFrom} error={fields.windowFrom} disabled={busy} onChange={(e) => set('windowFrom', e.target.value)} />
          <TextField label="Until" type="date" optional value={form.windowUntil} error={fields.windowUntil} disabled={busy} onChange={(e) => set('windowUntil', e.target.value)} />
        </div>
      )}
      {form.when === 'occasions' && (
        <div className="flex flex-col gap-3">
          {entries.length > 0
            ? <ChoiceRow<string> multiple legend="These occasions" choices={entries.map((e) => ({ value: e.id, label: e.name }))} value={form.calendarEntryIds} onChange={(v) => set('calendarEntryIds', v as string[])} disabled={busy} />
            : <p className="text-[12.5px] text-muted-foreground">{calendarNote || 'Your calendar has no entries yet. You can still choose a kind of occasion.'}</p>}
          {err('calendarEntryIds')}
          <ChoiceRow<string> multiple legend="Or any occasion of a kind" choices={OCCASION_KIND_CHOICES} value={form.occasionKinds} onChange={(v) => set('occasionKinds', v as string[])} disabled={busy} />
          {err('occasionKinds')}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label="Most uses" optional inputMode="numeric" value={form.maxUses} error={fields.maxUses} disabled={busy} placeholder="No limit" hint={`Once it has been used this many times, no more posts may use this ${WORDS[target]}. Leave empty for no limit.`} onChange={(e) => set('maxUses', e.target.value)} />
        <TextField label="Days between uses" inputMode="numeric" value={form.minGapDays} error={fields.minGapDays} disabled={busy} hint="Posts closer together than this may not use it again. 0 means no gap." onChange={(e) => set('minGapDays', e.target.value)} />
        {target === 'template' && <TextField label="Most in one batch" optional inputMode="numeric" value={form.maxPerBatch} error={fields.maxPerBatch} disabled={busy} placeholder="No limit" onChange={(e) => set('maxPerBatch', e.target.value)} />}
      </div>
      <ChoiceRow<string> multiple legend="Networks" hint="None chosen means any network." choices={NETWORKS.map((n) => ({ value: n, label: networkLabel(n) }))} value={form.networks} onChange={(v) => set('networks', v as string[])} disabled={busy} />
      {err('networks')}
      {err('')}
    </>
  );
}
