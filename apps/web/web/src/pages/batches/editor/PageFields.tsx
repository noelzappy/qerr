// The form for one classic design, or for one page of a carousel: the kind of post (the brand's post types), the design (a classic layout),
// then the fields that layout takes. Fields the form does not show stay untouched in the object and can be edited in the advanced JSON.
// The stored keys are unchanged: the post type is `series`, the layout `template`.
import { SelectField, TextAreaField, TextField } from '@/components/kit';
import { ArtefactEditor, LedgerFields, PassbookFields } from './ArtefactEditor';
import { HeadlineField } from './HeadlineField';
import { ImageOptions } from './ImageOptions';
import { ListEditor } from './ListEditor';
import { PicturePicker } from './PicturePicker';
import { StatsEditor } from './StatsEditor';
import { TemplateChooser } from './TemplateChooser';
import { chooseLayout, withField } from '../design-model';
import { FIELD_LABEL, TEMPLATE_FIELDS, type FieldSpec, type Json } from './types';

const text = (v: unknown) => (typeof v === 'string' ? v : '');

export interface SeriesOption { key: string; name: string }

interface Props {
  design: Json;
  onChange: (next: Json) => void;
  series: SeriesOption[];
  disabled?: boolean;
  // A page of a carousel: it may not be a carousel itself, and its kind of post (post type) and top label are optional.
  inCarousel?: boolean;
  // Only the design (layout), the kind of post (post type) and the top label: the frame of a whole carousel.
  frameOnly?: boolean;
}

export function PageFields({ design, onChange, series, disabled, inCarousel, frameOnly }: Props) {
  const d = design;
  const chosen = text(d.template);

  const setField = (key: string, value: unknown) => onChange(withField(d, key, value));
  const choose = (v: string) => onChange(chooseLayout(d, v));

  function setPicture(next: { image?: string; vaultItemId?: string }) {
    const out: Json = { ...d };
    delete out.image;
    delete out.vaultItemId;
    if (next.image) out.image = next.image;
    if (next.vaultItemId) out.vaultItemId = next.vaultItemId;
    onChange(out);
  }

  function builtIn(f: FieldSpec) {
    const label = f.label ?? FIELD_LABEL[f.name] ?? f.name;
    switch (f.kind) {
      case 'headline':
        return <HeadlineField key={f.name} label={label} required={f.required} value={text(d[f.name])} disabled={disabled} maxLength={f.max} onChange={(v) => setField(f.name, v)} />;
      case 'text':
        return <TextAreaField key={f.name} label={label} optional={!f.required} rows={2} maxLength={f.max} hint={f.hint} value={text(d[f.name])} disabled={disabled} onChange={(e) => setField(f.name, e.target.value)} />;
      case 'short':
        return <TextField key={f.name} label={label} optional={!f.required} maxLength={f.max} hint={f.hint} value={text(d[f.name])} disabled={disabled} onChange={(e) => setField(f.name, e.target.value)} />;
      case 'stats':
        return <StatsEditor key={f.name} value={d.stats} disabled={disabled} onChange={(v) => setField('stats', v)} />;
      case 'pills':
        return <ListEditor key={f.name} label="Pills" addLabel="Add a pill" max={4} maxChars={28} value={d.pills} disabled={disabled} onChange={(v) => setField('pills', v)} />;
      case 'checks':
        return <ListEditor key={f.name} label="Tick list" addLabel="Add a tick" max={4} maxChars={48} value={d.checks} disabled={disabled} onChange={(v) => setField('checks', v)} />;
      case 'artefact':
        return <ArtefactEditor key={f.name} value={d.artefact} disabled={disabled} onChange={(v) => setField('artefact', v)} />;
      case 'table':
        return <LedgerFields key={f.name} value={d} disabled={disabled} onChange={onChange} />;
      case 'passbook':
        return <PassbookFields key={f.name} value={d} disabled={disabled} onChange={onChange} />;
      case 'picture':
        return <PicturePicker key={f.name} required={f.required} value={{ image: text(d.image) || undefined, vaultItemId: text(d.vaultItemId) || undefined }} disabled={disabled} onChange={setPicture} />;
    }
  }

  const specs = !frameOnly ? TEMPLATE_FIELDS[text(d.template)] : undefined;
  const typeHint = `One of the brand's post types, such as a tip: each has its own colours.${inCarousel ? " Uses the carousel's when empty." : ''}`;
  const labelHint = inCarousel ? "Small text at the top of the image, up to 40 characters. Uses the carousel's when empty." : 'Small text at the top of the image, up to 40 characters.';

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SelectField
        label="Kind of post" optional value={text(d.series)} disabled={disabled} hint={typeHint} className="sm:w-1/2"
        onValueChange={(v) => setField('series', v)}
        options={[{ value: '', label: 'None' }, ...series.map((s) => ({ value: s.key, label: s.name }))]}
      />
      <TemplateChooser value={chosen} onChange={choose} disabled={disabled} page={!!inCarousel} />
      {specs?.map(builtIn)}
      {!frameOnly && <ImageOptions design={d} onChange={onChange} disabled={disabled} />}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        <TextField label="Top label" optional maxLength={40} value={text(d.label)} disabled={disabled} hint={labelHint} onChange={(e) => setField('label', e.target.value)} />
      </div>
    </div>
  );
}
