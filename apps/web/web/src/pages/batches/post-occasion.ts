// The post page's occasion picker: the calendar's entries as choices, soonest first as the calendar lists them. "No occasion"
// is the empty value. A post that names an entry the list does not hold (still loading) keeps it as a choice, so the picker
// never shows a saved occasion as empty.
export interface OccasionEntry { id: string; name: string; occurrences?: Array<{ start: string }> }

const dayLabel = (v: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : v;
};

export function occasionOptions(entries: readonly OccasionEntry[], current: string): Array<{ value: string; label: string }> {
  const out = [{ value: '', label: 'No occasion' }, ...entries.map((e) => {
    const start = e.occurrences?.[0]?.start;
    return { value: e.id, label: start ? `${e.name} (${dayLabel(start)})` : e.name };
  })];
  if (current && !out.some((o) => o.value === current)) out.push({ value: current, label: 'The occasion on this post' });
  return out;
}
