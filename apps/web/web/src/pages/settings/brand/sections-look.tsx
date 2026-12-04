// Brand and look, Colours, Type, Surfaces and photos.
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Hint, Notice } from '@/components/kit';
import { SegmentedField } from '@/components/kit/segmented-field';
import { groundColours, type BrandSettings } from '../brand-types';
import { LogoColours } from './logo-colours';
import { Section } from '../section';
import { ColourRoles, LookFields, TypeFields, styleSwatches } from '../style-fields';
import { ColourField } from './fields';
import { LOOK_HINT, type BrandCtx } from './model';
import { Changes, Readability } from './preview';
import { ContrastDisplay } from './contrast-display';

// Each choice drawn as the corner it makes.
const corner = (r: string) => <span aria-hidden="true" className="mr-1.5 inline-block size-3 border-[1.5px] border-current" style={{ borderRadius: r }} />;
const CORNERS: Array<{ value: BrandSettings['corners']; label: ReactNode }> = [
  { value: 'square', label: <>{corner('0')}Square</> }, { value: 'soft', label: <>{corner('3px')}Softly rounded</> }, { value: 'round', label: <>{corner('999px')}Round</> },
];

export function ColoursSection({ ctx }: { ctx: BrandCtx }) {
  const { s, set, fields, look, view } = ctx;
  const setColour = (k: keyof BrandSettings['colours'], v: string) => ctx.update((cur) => ({ ...cur, colours: { ...cur.colours, [k]: v } }));
  const checks = look?.checks ?? view.checks;
  const customised = Object.values(s.roles).reduce((n, g) => n + Object.values(g).filter(Boolean).length, 0);
  return (
    <Section id="colours" title="Colours" description="Four colours to start from: they make every colour of your posts. Set any single colour yourself under Fine-tune. The check below says whether text stays readable on each page colour.">
      <div className="grid gap-3 md:grid-cols-2">
        <ColourField label="Primary" hint="Your main brand colour" value={s.colours.primary} onChange={(v) => setColour('primary', v)} error={fields['colours.primary']} />
        <ColourField label="Accent" hint="Highlights, numbers and buttons on dark pages" value={s.colours.accent} onChange={(v) => setColour('accent', v)} error={fields['colours.accent']} />
        <ColourField label="Dark" hint="Text, and the dark page colour" value={s.colours.dark} onChange={(v) => setColour('dark', v)} error={fields['colours.dark']} />
        <ColourField label="Light" hint="The light tint behind quiet pages" value={s.colours.light} onChange={(v) => setColour('light', v)} error={fields['colours.light']} />
      </div>
      <LogoColours src={ctx.logoUrl(view.logos.full) ?? ctx.logoUrl(view.logos.mark)} colours={s.colours} onUse={setColour} />
      {['grounds', 'text', 'accents', 'gradient', 'surfaces'].some((k) => k in (view.advanced ?? {})) && (
        <Notice tone="info">Imported brand settings (see Advanced) set the exact page and text colours, so changing these four colours has little effect. Clear them under Advanced to let these colours decide.</Notice>
      )}
      <Changes changes={look?.changes ?? []} />
      <SegmentedField label="Corners" hint="How rounded cards, panels and buttons are." value={s.corners} onValueChange={(v) => set('corners', v as BrandSettings['corners'])} options={CORNERS} />
      <ContrastDisplay value={s.contrastDisplay} onChange={(v) => set('contrastDisplay', v)} error={fields.contrastDisplay} />
      <Readability checks={checks} />
      <details className="border-t pt-3" open={customised > 0}>
        <summary className="cursor-pointer text-[13.5px] font-medium">
          Fine-tune each colour (advanced) <span className="font-normal text-muted-foreground">{customised ? `(${customised} set by you)` : '(all made from the four colours)'}</span>
        </summary>
        <div className="mt-3"><ColourRoles roles={s.roles} palette={look?.palette ?? null} onChange={(roles) => set('roles', roles)} /></div>
      </details>
    </Section>
  );
}

// One line pointing to Settings, Looks, which lays out every post; the settings below it are the ones the look reads too.
function LookPointer() {
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[13px] text-muted-foreground">
      <span>Your look lays out the posts.</span>
      <Hint about="the look in use">{LOOK_HINT}</Hint>
      <Link to="/settings/looks" className="rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">Settings, Looks</Link>
    </p>
  );
}

export function TypeSection({ ctx }: { ctx: BrandCtx }) {
  const { s, view } = ctx;
  return (
    <Section id="type" title="Type" description="How headlines, body text and labels are set. Leave a value empty to keep the brand's own.">
      <LookPointer />
      <p className="text-[13px] text-muted-foreground">Fonts you choose here are saved straight away, not with the Save bar.</p>
      <TypeFields
        style={s.style} fonts={view.fontSources} version={view.updatedAt ?? ''} busy={ctx.busy}
        onChange={(type) => ctx.update((cur) => ({ ...cur, style: { ...cur.style, type } }))}
        onUpload={(role, f, fam) => ctx.uploadFont(f, fam, role)} onGoogle={(role, fam) => ctx.pickGoogleFont(role, fam)} onRemove={(role) => ctx.askRemoveFont(role)}
      />
    </Section>
  );
}

export function SurfacesSection({ ctx }: { ctx: BrandCtx }) {
  const { s, set } = ctx;
  const swatches = styleSwatches(s.colours, ctx.look?.palette ?? null, groundColours(s.colours, s.roles));
  return (
    <Section id="surfaces" title="Surfaces and photos" description="What happens to photos, and where the logo goes.">
      <LookPointer />
      <LookFields swatches={swatches} style={s.style} onChange={(style) => set('style', style)} />
    </Section>
  );
}

