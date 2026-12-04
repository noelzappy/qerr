// The number fields of Brand and look as presets first (pattern 3): the photo strength. Each preset shows a tiny picture of its value; "Custom…" gives the exact number in the same range the
// server checks. A typed number out of range holds the Save bar (like the other brand fields) until it is fixed.
import { useId, useState, type ReactNode } from 'react';
import { PresetNumber, numberProblem, type NumberPreset } from '@/components/kit';
import { useReportProblem } from './status';
import { SolidVisual } from './pickers';

export function RangePreset({ label, hint, presets, value, onChange, min, max, step, unit, empty, error, note, className, tag, customStart }: {
  label: string; hint?: ReactNode; presets: NumberPreset[]; value: number | null; onChange: (v: number | null) => void;
  min: number; max: number; step: number; unit?: string; error?: string; note?: string; className?: string; tag?: ReactNode; customStart?: number;
  // a first choice for no number at all (null): the brand's own
  empty?: { label: string; visual?: ReactNode };
}) {
  const id = useId();
  const [bad, setBad] = useState<number | null>(null);
  useReportProblem(`preset-${id}`, bad !== null ? `${label}: ${numberProblem(bad, min, max)}` : '');
  return (
    <PresetNumber
      label={label} hint={hint} presets={presets} value={value} min={min} max={max} step={step} unit={unit} error={error} note={note} className={className} tag={tag} customStart={customStart}
      onChange={(v) => { setBad(null); onChange(v); }} onInvalid={(v) => setBad(v)}
      empty={empty ? { ...empty, onChoose: () => { setBad(null); onChange(null); } } : undefined}
    />
  );
}


// How strong a tint or colour overlay is on photos (0 to 1), each preset drawn in the chosen colour.
export const STRENGTH_VALUES = [{ value: 0.25, label: 'Light' }, { value: 0.5, label: 'Medium' }, { value: 0.75, label: 'Strong' }, { value: 1, label: 'Full' }];
export function PhotoStrengthField({ value, onChange, colour, className }: { value: number; onChange: (v: number) => void; colour: string; className?: string }) {
  return (
    <RangePreset label="Strength" className={className} hint="How strongly the colour shows on photos." presets={STRENGTH_VALUES.map((p) => ({ ...p, visual: <SolidVisual opacity={p.value} colour={colour} /> }))}
      value={value} onChange={(v) => onChange(v ?? 0.5)} min={0} max={1} step={0.05} />
  );
}
