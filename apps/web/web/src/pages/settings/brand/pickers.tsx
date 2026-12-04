// Brand and look, the choices drawn as what they look like instead of named in a dropdown: photo treatments as a treated picture
// and the logo's place as small page diagrams. Each is a group of real radio buttons (arrow keys move, one tab stop) named by its label; the words stay beside each
// picture. The tiny pictures for the presets of the number fields (pattern 3) are here too.
import { type ReactNode } from 'react';
import { Hint } from '@/components/kit';
import { cn } from '@/lib/utils';
import { CardChoice, PictureThumb } from '../looks/settings/controls';
import { swatchOf, type Swatches } from '../looks/design-colours';
import { type StyleSettings } from '../brand-types';

// A label with its hint, above a row of picture cards.
function PictureField({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      <div className="flex min-h-5 items-center gap-1 text-sm leading-none font-medium">{label}{hint && <Hint about={label}>{hint}</Hint>}</div>
      {children}
    </div>
  );
}

// ---- photos ----

export const PHOTO_WORDS: Record<string, string> = { none: 'As shot', tint: 'Tinted', duotone: 'Duotone', overlay: 'Colour overlay' };

export function PhotoTreatmentPicker({ value, onChange, photo, swatches, hint }: {
  value: string; onChange: (v: StyleSettings['photo']['treatment']) => void; photo: StyleSettings['photo']; swatches: Swatches; hint?: ReactNode;
}) {
  const colour = swatchOf(swatches, photo.colour);
  const duo: [string, string] = [swatchOf(swatches, photo.shadows), swatchOf(swatches, photo.highlights)];
  // Each treatment drawn at the strength set now (or a middling one, for a treatment not chosen yet).
  const strength = value === 'tint' || value === 'overlay' ? photo.strength : 0.5;
  return (
    <PictureField label="Photos" hint={hint}>
      <CardChoice legend="Photos" className="grid grid-cols-4 gap-2 sm:max-w-[26rem]" value={value} onChange={(v) => onChange(v as StyleSettings['photo']['treatment'])}
        options={(['none', 'tint', 'duotone', 'overlay'] as const).map((t) => ({
          id: t, label: PHOTO_WORDS[t]!, preview: <PictureThumb treat={t} tint={colour} grain={false} strength={strength} duo={duo} />,
        }))} />
    </PictureField>
  );
}

// ---- the logo's place ----

const PAGE = 'h-auto w-full rounded-[3px] border';

export const LOGO_WORDS: Record<string, string> = { auto: 'As laid out', 'top-left': 'Top left', 'top-right': 'Top right', 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right' };

// A page with its text lines and the logo (a mark and a name) in one corner; "as laid out" shows the logo where a page usually has
// it and the other corners as outlines.
function LogoPlaceDiagram({ place, colour }: { place: string; colour: string }) {
  const at = (p: string) => ({ x: p.endsWith('right') ? 46 : 8, y: p.startsWith('bottom') ? 84 : 8 });
  const logo = (p: string, faint = false) => {
    const { x, y } = at(p);
    return faint
      ? <rect key={p} x={x} y={y} width="26" height="8" rx="1.5" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeDasharray="2 1.5" strokeWidth="0.8" />
      : <g key={p}><rect x={x} y={y} width="8" height="8" rx="2" fill={colour} /><rect x={x + 10} y={y + 2.5} width="16" height="3" rx="1.5" fill="currentColor" opacity="0.7" /></g>;
  };
  const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  return (
    <svg viewBox="0 0 80 100" className={cn(PAGE, 'text-foreground')} aria-hidden="true">
      <rect width="80" height="100" fill="var(--background)" />
      {[34, 41, 48].map((y, i) => <rect key={y} x="8" y={y} width={i === 2 ? 34 : 60} height="4" rx="2" fill="currentColor" opacity="0.2" />)}
      {place === 'auto' ? <>{corners.slice(1).map((c) => logo(c, true))}{logo('top-left')}</> : logo(place)}
    </svg>
  );
}

export function LogoPlacePicker({ value, onChange, colour, hint }: { value: string; onChange: (v: StyleSettings['logo']) => void; colour: string; hint?: ReactNode }) {
  return (
    <PictureField label="Logo" hint={hint}>
      <CardChoice legend="Logo" className="grid grid-cols-3 gap-2 sm:grid-cols-5" value={value} onChange={(v) => onChange(v as StyleSettings['logo'])}
        options={(['auto', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const).map((p) => ({ id: p, label: LOGO_WORDS[p]!, preview: <LogoPlaceDiagram place={p} colour={colour} /> }))} />
    </PictureField>
  );
}

// ---- tiny pictures for the presets of the number fields ----

// A bar as solid as the value: for opacity and strength.
export const SolidVisual = ({ opacity, colour }: { opacity: number; colour?: string }) => (
  <span className="relative block h-3 w-[22px] overflow-hidden rounded-[2px] border bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:6px_6px]">
    <span className="absolute inset-0" style={{ background: colour ?? 'currentColor', opacity }} />
  </span>
);
// A part of a bar filled: how much of a budget this month's spending is.
export const ShareVisual = ({ share }: { share: number }) => (
  <span className="block h-1.5 w-[26px] overflow-hidden rounded-full bg-muted-foreground/25">
    <span className={cn('block h-full rounded-full', share >= 1 ? 'bg-destructive' : 'bg-foreground/70')} style={{ width: `${Math.round(Math.min(1, share) * 100)}%` }} />
  </span>
);
// A logo as a bar, the name part (from `at`, a share of the width) lighter than the mark.
export const LogoSplitVisual = ({ at }: { at: number }) => (
  <span className="flex h-2.5 w-[26px] overflow-hidden rounded-[2px] border border-foreground/30">
    <span className="h-full bg-foreground/80" style={{ width: `${Math.round(Math.min(1, Math.max(0, at)) * 100)}%` }} />
    <span className="h-full flex-1 bg-foreground/20" />
  </span>
);
// A mark, the gap after it and the name; the gap drawn wider as it grows (`share` of the logo's height, 0 to about 1).
export const GapVisual = ({ share }: { share: number }) => (
  <span className="flex h-2.5 items-center">
    <span className="size-2.5 rounded-[2px] bg-foreground/80" />
    <span style={{ width: `${Math.round(Math.min(1, Math.max(0, share)) * 10)}px` }} />
    <span className="h-1.5 w-3 rounded-full bg-foreground/40" />
  </span>
);
