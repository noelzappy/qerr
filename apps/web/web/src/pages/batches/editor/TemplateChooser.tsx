// "Design" for a brand on classic layouts: the built-in layouts in groups (the kit's select, with groups). A value is an engine
// template name.
import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PAGE_TEMPLATES } from '../design-model';
import { LAYOUT_CATALOGUE, LAYOUT_GROUPS } from './catalogue';

// page: the layout of one page of a carousel, so only what a page can be.
export function TemplateChooser({ value, onChange, disabled, page = false, error }: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  page?: boolean;
  error?: string;
}) {
  const id = useId();
  const builtIn = LAYOUT_CATALOGUE.find((l) => l.value === value);
  const choices = page ? PAGE_TEMPLATES : LAYOUT_CATALOGUE;
  // A value no choice has (one a page cannot use, or one the engine no longer draws) stays listed, under its name.
  const known = choices.some((l) => l.value === value);
  const purpose = builtIn?.purpose ?? '';
  const describedBy = [purpose ? `${id}-purpose` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>Design</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} className="w-full min-w-0 max-sm:h-11 max-sm:text-base" aria-invalid={error ? true : undefined} aria-describedby={describedBy}>
          <SelectValue placeholder="Choose a design" />
        </SelectTrigger>
        <SelectContent position="popper" className="max-h-[min(24rem,var(--radix-select-content-available-height))]">
          {!known && value !== '' && <SelectItem value={value}>{value}</SelectItem>}
          {LAYOUT_GROUPS.filter((g) => choices.some((l) => l.group === g)).map((g) => (
            <SelectGroup key={g}>
              <SelectLabel>{g}</SelectLabel>
              {choices.filter((l) => l.group === g).map((l) => <SelectItem key={l.value} value={l.value}>{l.name}</SelectItem>)}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {purpose && <p id={`${id}-purpose`} className="text-[13px] text-muted-foreground">{purpose}</p>}
      {error && <p id={`${id}-error`} className="text-[13px] font-medium text-destructive" role="alert">{error}</p>}
    </div>
  );
}
