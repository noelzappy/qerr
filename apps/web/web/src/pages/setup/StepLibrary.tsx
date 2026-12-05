// Step 6, Facts and pictures: the first few things the AI may use. A fact is written here and confirmed by the person who adds it; a
// picture is uploaded with its description, licence and who is in it, the way the upload page does it (the file checked first, then the
// item, then the file: POST /api/vault/file-check, POST /api/vault, POST /api/vault/:id/file), and confirmed only when its rights are
// settled (its own or a recorded licence, nobody shown without consent). Each item gets its default
// usage rule from the server when it is made; rules are changed in the Library. It can wait.
import { useState } from 'react';
import { FilePlus2, ImagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../api';
import { errorMessage, formProblem } from '../../lib/errors';
import { BusyButton, FormProblem, SegmentedField, TextAreaField, TextField } from '@/components/kit';
import { cn } from '@/lib/utils';
import { makeRow, rowPayload, validateRow, type UploadRow } from '../library/upload-rows';
import { ACCEPT, fileProblem, LICENCE_CHOICES, PEOPLE_CHOICES, peopleFlags, peopleOf, type Licence, type People } from '../library/util';
import { StepActions, StepHeader, type StepProps } from './parts';

function Count({ n, one, many }: { n: number; one: string; many: string }) {
  return <span className={cn('rounded-full border px-2 py-px text-[12px]', n > 0 ? 'border-primary/40 text-foreground' : 'text-muted-foreground')}>{n} {n === 1 ? one : many}</span>;
}

function AddFact({ onAdded }: { onAdded: () => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function add() {
    const problems: Record<string, string> = {};
    if (!title.trim()) problems.title = 'Give the fact a short title';
    if (!body.trim()) problems.body = 'Write the fact itself';
    setFields(problems);
    if (Object.keys(problems).length) return;
    setBusy(true); setError('');
    try {
      const { item } = await api.post<{ item: { id: string } }>('/api/vault', { kind: 'fact', title: title.trim(), body: body.trim() });
      // the person who wrote it here confirms it: only confirmed facts are offered to the AI
      await api.post(`/api/vault/${item.id}/confirm`);
      setTitle(''); setBody('');
      toast.success('Fact added and confirmed');
      await onAdded();
    } catch (e) {
      setError(formProblem(e, ['title', 'body']));
    } finally { setBusy(false); }
  }
  return (
    <div className="flex flex-col gap-3">
      <TextField label="Title" value={title} onChange={(e) => setTitle(e.target.value)} error={fields.title} maxLength={200} placeholder="Baked before six" />
      <TextAreaField label="The fact" hint="Something true about the business, in your own words. The AI writes posts from it." value={body} onChange={(e) => setBody(e.target.value)} error={fields.body} rows={2} maxLength={2000} placeholder="Every loaf is baked on the premises before 6am." />
      <FormProblem error={error} />
      <div><BusyButton type="button" variant="outline" size="sm" className="max-sm:min-h-11" loading={busy} onClick={() => void add()}><FilePlus2 aria-hidden="true" />Add and confirm</BusyButton></div>
    </div>
  );
}

function AddPicture({ onAdded }: { onAdded: () => Promise<void> }) {
  const [row, setRow] = useState<UploadRow | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const choose = (file: File) => {
    const why = fileProblem(file, 'photo');
    if (why) { setError(why); return; }
    if (row) URL.revokeObjectURL(row.previewUrl);
    setError(''); setFields({});
    setRow(makeRow(file, URL.createObjectURL(file), 'photo'));
  };
  const edit = (change: Partial<UploadRow>) => setRow((r) => (r ? { ...r, ...change } : r));
  const settled = !!row && (row.licence === 'own' || row.licence === 'licensed') && peopleOf(row) !== 'no-consent';

  async function add() {
    if (!row) return;
    const problems = validateRow(row, 'photo');
    setFields(problems);
    if (Object.keys(problems).length) return;
    setError('');
    let id: string | null = null;
    try {
      const body = new FormData();
      body.append('file', row.file);
      // the file is checked first, so a file the server refuses never leaves an empty item behind
      setBusy('Checking the file');
      await api.upload('/api/vault/file-check?role=photo', body);
      setBusy('Saving the picture');
      id = (await api.post<{ item: { id: string } }>('/api/vault', { ...rowPayload(row, 'photo'), role: 'photo' })).item.id;
      try {
        await api.upload(`/api/vault/${id}/file`, body);
      } catch (e) {
        await api.delete(`/api/vault/${id}`).catch(() => undefined);
        id = null;
        throw e;
      }
      // confirmed only with its rights settled: a licence of its own or a recorded one, and no one shown without consent
      if (settled) await api.post(`/api/vault/${id}/confirm`);
      URL.revokeObjectURL(row.previewUrl);
      setRow(null);
      toast.success(settled ? 'Picture added and confirmed' : 'Picture added. Confirm it in the Library once its rights are settled.');
      await onAdded();
    } catch (e) {
      setError(formProblem(e, ['title', 'body', 'licence']));
    } finally { setBusy(''); }
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-[13px] font-medium hover:bg-muted/60 max-sm:min-h-11 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
        <ImagePlus className="size-4" aria-hidden="true" />{row ? 'Choose another picture' : 'Choose a picture'}
        <input type="file" accept={ACCEPT} className="sr-only" disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) choose(f); }} />
      </label>
      {row && (
        <div className="flex flex-col gap-3 sm:flex-row">
          <img src={row.previewUrl} alt="" className="h-32 w-32 shrink-0 rounded-md border object-cover" />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <TextField label="Title" value={row.title} onChange={(e) => edit({ title: e.target.value, titleAuto: false })} error={fields.title} maxLength={200} />
            <TextAreaField label="What it shows" hint="The AI reads this to choose the picture." value={row.body} onChange={(e) => edit({ body: e.target.value })} error={fields.body} rows={2} maxLength={2000} />
            <SegmentedField<Licence> label="Licence" value={row.licence} onValueChange={(v) => edit({ licence: v, licenceOwn: true })} options={LICENCE_CHOICES} />
            <SegmentedField<People> label="People" value={peopleOf(row)} onValueChange={(v) => edit({ ...peopleFlags(v), peopleOwn: true })} options={PEOPLE_CHOICES} />
            <div><BusyButton type="button" variant="outline" size="sm" className="max-sm:min-h-11" loading={!!busy} onClick={() => void add()}>{busy || (settled ? 'Add and confirm' : 'Add')}</BusyButton></div>
            {!settled && <p className="text-[12.5px] text-muted-foreground">With its licence unrecorded or people shown without consent, it is added unconfirmed: the AI does not use it until you confirm it in the Library.</p>}
          </div>
        </div>
      )}
      <FormProblem error={error} />
    </div>
  );
}

export function StepLibrary({ status, reload, mark, next }: StepProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lib = status.steps.library;
  const refresh = async () => { try { await reload(); } catch (e) { setError(errorMessage(e)); } };
  async function proceed() { setBusy(true); try { await reload(); next(); } finally { setBusy(false); } }
  async function skip() { setBusy(true); try { await mark('library', 'skipped'); next(); } finally { setBusy(false); } }

  return (
    <div className="flex flex-col gap-5">
      <StepHeader title="Facts and pictures">The AI writes only from confirmed facts and uses only your pictures. Add a first few; the Library holds the rest.</StepHeader>

      <section aria-labelledby="facts-title" className="flex flex-col gap-3">
        <div className="flex items-center gap-2"><h2 id="facts-title" className="text-[14px] font-semibold">A fact</h2><Count n={lib.facts} one="confirmed fact" many="confirmed facts" /></div>
        <AddFact onAdded={refresh} />
      </section>

      <section aria-labelledby="pictures-title" className="flex flex-col gap-3 border-t pt-4">
        <div className="flex items-center gap-2"><h2 id="pictures-title" className="text-[14px] font-semibold">A picture</h2><Count n={lib.pictures} one="picture" many="pictures" /></div>
        <AddPicture onAdded={refresh} />
      </section>

      <p className="text-[12.5px] text-muted-foreground">Each one is used under its default rule: when, how often and where. Change the rules in the Library.</p>
      <FormProblem error={error} />
      <StepActions step="library" busy={busy} onSkip={lib.done ? undefined : () => void skip()}
        primary={lib.done || lib.facts > 0 || lib.pictures > 0 ? undefined : <></>} onPrimary={() => void proceed()} />
    </div>
  );
}
