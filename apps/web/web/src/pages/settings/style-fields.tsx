// The style layer's fields in Settings, Brand and look: the colour roles, the type roles' fonts, the photo treatment and the
// logo's place. Each field is a choice from Qerr's fixed lists or a number in its range; the server
// checks every value again before anything is saved.
import { type ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Hint } from '@/components/kit';
import { SegmentedField } from '@/components/kit/segmented-field';
import { Button } from '@/components/ui/button';
import {
  DISPLAY_FONTS, LABEL_FONTS, ROLE_GROUPS, ROLE_LABEL, STYLE_COLOURS,
  emptyRoles, optionsOf, type BrandRoles, type FontRole, type FontSource, type Palette, type RoleGroup, type StyleSettings,
} from './brand-types';
import { LogoPlacePicker, PhotoTreatmentPicker } from './brand/pickers';
import { PhotoStrengthField } from './brand/preset-fields';
import { RoleTile } from './brand/role-grid';
import { RoleFont } from './font-source';
import { RolePicker } from './looks/design-controls';
import type { Swatches } from './looks/design-colours';

// Short words for a segment, with the full sentence as its tooltip.
const short = (list: readonly string[], words: Record<string, string>, where?: Parameters<typeof optionsOf>[1]) =>
  optionsOf(list, where).map((o) => ({ value: o.value, label: words[o.value] ?? o.label, title: o.label }));
const FONT_WORDS: Record<string, string> = { body: 'Body font', label: 'Label font', own: 'Its own', mono: 'Mono' };
// The colours a photo can take (STYLE_COLOURS), as swatches of the brand's own colours: the page colours and the four roles.
export const STYLE_COLOUR_WORD = (c: string): string => LABELS_FOR_COLOUR[c] ?? c;
const LABELS_FOR_COLOUR: Record<string, string> = Object.fromEntries(optionsOf(STYLE_COLOURS).map((o) => [o.value, o.label]));
export function styleSwatches(colours: { primary: string; accent: string; dark: string; light: string }, palette: Palette | null, grounds: Record<string, string>): Swatches {
  const a = palette?.accents ?? {}, t = palette?.text ?? {}, g = palette?.grounds ?? {};
  return {
    ...grounds, ...g,
    primary: a.primary ?? colours.primary, accent: a.gold ?? colours.accent, ink: t.ink ?? colours.dark, inverse: t.inverse ?? '#ffffff',
  };
}

// ---- colour roles ----

// What a role is now: the colour people set, or the one the server made from the four colours.
const paletteValue = (p: Palette | null, group: RoleGroup, key: string): string | undefined => (p?.[group] as Record<string, string> | undefined)?.[key];

// The roles under plain headings; the two panel groups the server keeps apart read as one set to people.
const ROLE_SETS: Array<{ title: string; groups: RoleGroup[] }> = [
  { title: 'Page colours', groups: ['grounds'] },
  { title: 'Text', groups: ['text'] },
  { title: 'Accents', groups: ['accents'] },
  { title: 'Panels and cards', groups: ['surfaces', 'slabs'] },
];

export function ColourRoles({ roles, palette, onChange }: { roles: BrandRoles; palette: Palette | null; onChange: (r: BrandRoles) => void }) {
  const setCount = Object.values(roles).reduce((n, g) => n + Object.values(g).filter(Boolean).length, 0);
  const put = (group: RoleGroup, key: string, v: string | undefined) => {
    const next = { ...roles, [group]: { ...roles[group] } };
    if (v) next[group][key] = v; else delete next[group][key];
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 text-[13px] text-muted-foreground">
          Each colour posts use.
          <Hint about="the colour list">A colour you do not set is made from the four colours above, and text colours among them are adjusted until they read. A colour you set is used exactly as you set it; if it is hard to read, the colour check says so.</Hint>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!setCount} onClick={() => onChange(emptyRoles())}><RotateCcw aria-hidden="true" /> Reset all to automatic{setCount ? ` (${setCount} set)` : ''}</Button>
      </div>
      {ROLE_SETS.map((set) => (
        <fieldset key={set.title} className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[13.5px] font-semibold">{set.title}</legend>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {set.groups.flatMap((group) => ROLE_GROUPS[group].keys.map((k) => (
              <RoleTile key={`${group}.${k}`} label={ROLE_LABEL[`${group}.${k}`] ?? k} value={roles[group][k] ?? paletteValue(palette, group, k)} set={!!roles[group][k]}
                onSet={(v) => put(group, k, v || undefined)} onReset={() => put(group, k, undefined)} />
            )))}
          </ul>
        </fieldset>
      ))}
    </div>
  );
}

// ---- type ----

// One type role: its font (built in, or a file of its own) and the font file. The look sets case, spacing and size itself; a
// role's weight is kept in the brand (written to the pack when a brand file or import sets it) but not asked for here.
function TypeRoleFields({ title, hint, font, fontFile }: { title: string; hint: string; font?: ReactNode; fontFile?: ReactNode }) {
  if (!font && !fontFile) return null;
  return (
    <fieldset className="mt-5 flex min-w-0 flex-col gap-3 first:mt-0">
      <legend className="mb-2 flex items-center gap-1 text-[13.5px] font-semibold">{title}<Hint about={title}>{hint}</Hint></legend>
      {font && <div className="grid gap-3 sm:grid-cols-2">{font}</div>}
      {fontFile}
    </fieldset>
  );
}

export function TypeFields({ style, onChange, fonts, version, busy, onUpload, onGoogle, onRemove }: {
  style: StyleSettings;
  onChange: (t: StyleSettings['type']) => void; fonts: Record<FontRole, FontSource | null>; version: string;
  busy: string; onUpload: (role: FontRole, f: File, family: string) => void; onGoogle: (role: FontRole, family: string) => void; onRemove: (role: FontRole) => void;
}) {
  const t = style.type;
  const font = (role: FontRole) => <RoleFont role={role} current={fonts[role]} version={version} busy={busy} onUpload={onUpload} onGoogle={onGoogle} onRemove={onRemove} />;
  return (
    <div className="flex flex-col">
      <TypeRoleFields
        title="Headlines" hint="Headlines and big figures. Built in, they use the body font or the label font."
        fontFile={t.display.font === 'own' ? font('display') : undefined}
        font={<SegmentedField label="Font" value={t.display.font} onValueChange={(v) => onChange({ ...t, display: { ...t.display, font: v as typeof t.display.font } })} options={short(DISPLAY_FONTS, FONT_WORDS)} />}
      />
      <TypeRoleFields title="Body" hint="Sub lines, lists and captions, and headlines unless they have a font of their own. Built in, this is Inter." fontFile={font('body')} />
      <TypeRoleFields
        title="Labels" hint="Top labels, footers, the small label above a headline and the website. Figures in tables keep the monospaced font."
        fontFile={t.label.font === 'own' ? font('label') : undefined}
        font={<SegmentedField label="Font" value={t.label.font} onValueChange={(v) => onChange({ ...t, label: { ...t.label, font: v as typeof t.label.font } })} options={short(LABEL_FONTS, { ...FONT_WORDS, mono: 'Built-in mono' })} />}
      />
    </div>
  );
}

// ---- surfaces, decoration, photos, logo ----

// What a look reads from the brand's style besides colours and fonts: the photo treatment and the logo's place.
export function LookFields({ style, onChange, swatches }: {
  style: StyleSettings; onChange: (s: StyleSettings) => void;
  // the brand's colours for the colour choices (styleSwatches)
  swatches: Swatches;
}) {
  const p = style.photo;
  const set = <K extends keyof StyleSettings>(k: K, v: StyleSettings[K]) => onChange({ ...style, [k]: v });
  const logoField = <LogoPlacePicker value={style.logo} onChange={(v) => set('logo', v)} colour={swatches.primary ?? '#2f4b8f'}
    hint="Moves the logo on posters, editorial pages and photo posts, with what shares its edge; a page whose picture takes that edge keeps its logo where it is and follows the side. As laid out leaves it where each page puts it. A layout's own logo block stays where the layout puts it." />;
  const colour = (label: string, value: string, put: (v: string) => void) => (
    <RolePicker label={label} value={value} roles={[...STYLE_COLOURS]} swatches={swatches} wordOf={STYLE_COLOUR_WORD} onChange={(v) => { if (v) put(v); return ''; }} />
  );
  const photos = (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="md:col-span-2"><PhotoTreatmentPicker value={p.treatment} photo={p} swatches={swatches} onChange={(v) => set('photo', { ...p, treatment: v })}
        hint="Applied to photographs, never to phone or desktop screens. Text over photos is still checked." /></div>
      {(p.treatment === 'tint' || p.treatment === 'overlay') && <>
        {colour('Colour', p.colour, (v) => set('photo', { ...p, colour: v }))}
        <PhotoStrengthField className="md:col-span-2" value={p.strength} colour={swatches[p.colour] ?? '#2f4b8f'} onChange={(v) => set('photo', { ...p, strength: v })} />
      </>}
      {p.treatment === 'duotone' && <>
        {colour('Shadows in', p.shadows, (v) => set('photo', { ...p, shadows: v }))}
        {colour('Highlights in', p.highlights, (v) => set('photo', { ...p, highlights: v }))}
      </>}
    </div>
  );
  return <div className="flex flex-col gap-4">{photos}{logoField}</div>;
}
