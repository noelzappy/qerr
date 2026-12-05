// The simple tweaks of one of the company's own looks: the brand's colours by role, how the look uses colour, the typeface, and which
// designs are switched on. Nothing else: the rest is in Templates, Advanced. Each change saves through the route that owns it:
//   the brand's colours          PUT   /api/settings/brand                          (every look draws with them)
//   colour logic, typeface       PUT   /api/settings/looks/:slug/settings           (the look's own settings)
//   a design on or off           PATCH /api/settings/looks/:slug/compositions/:id   { enabled }
// A change to the look's settings or designs makes it a draft again: it is checked once more when it is published ("Use it").
// The guided setup shows it under a drafted or picked look; the Templates page reuses it.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { api } from '../../api';
import { errorMessage } from '../../lib/errors';
import { BusyButton, ErrorBlock, FormProblem, SwitchField } from '@/components/kit';
import { Skeleton } from '@/components/ui/skeleton';
import { mix, type BrandView } from '../settings/brand-types';
import { kindName, kindOrder, settingsOf } from '../settings/looks/look-model';
import type { FontFamilyInfo, LookCatalogue, OwnDetail } from '../settings/looks/look-types';
import { lookApi } from '../settings/looks/looks-api';
import { CardChoice, ColourDiagram, NEUTRAL_COLOURS } from '../settings/looks/settings/controls';
import { cardFontFamily, ensureFamily } from '../settings/looks/settings/load-fonts';
import { choose, CONTROLS, detect, LOGICS, OWN_FONT, PAIRINGS, pairingName, type PresetCtx } from '../settings/looks/settings/presets';
import { syncWeights } from '../settings/looks/settings/weights';
import { canSwitchOff, changedRoles, COLOUR_ROLES, designsByKind, type RoleColours } from './simple-tweaks';

export interface SimpleTweaksProps {
  // The own look's slug (own:<slug>).
  slug: string;
  // Called with the look after each change it saved (the brand's colours give the look as it was), so samples can be drawn again.
  onChanged?: (look: OwnDetail) => void;
  disabled?: boolean;
}

interface Loaded { look: OwnDetail; catalogue: LookCatalogue; fonts: FontFamilyInfo[]; brand: BrandView }

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-t pt-4 first:border-t-0 first:pt-0" aria-label={title}>
      <div className="flex flex-col gap-0.5">
        <h3 className="text-[14px] font-semibold">{title}</h3>
        {hint && <p className="text-[12.5px] text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

// The brand's colours by role, saved with the brand (PUT /api/settings/brand sends the whole brand). Until the company first saves its
// brand, the brand the page reads is the example pack's (its name, website and words): saving colours onto it would make that example
// the company's brand. So an unsaved brand offers no colour editor here, only the way to set up the company's own brand first.
export function BrandColours({ brand, colours, off, saving, onChange, onSave, onUndo }: {
  brand: Pick<BrandView, 'saved' | 'settings'>; colours: RoleColours; off: boolean; saving: boolean;
  onChange: (next: RoleColours) => void; onSave: () => void; onUndo: () => void;
}) {
  if (!brand.saved) {
    return (
      <p className="text-[13px] text-muted-foreground" role="note">
        Your brand is not saved yet, so its colours cannot be changed here: they are saved with your brand's name and words.{' '}
        <Link to="/settings/brand" className="font-medium text-foreground underline underline-offset-2">Set up your brand</Link> first.
      </p>
    );
  }
  const changed = changedRoles(brand.settings.colours, colours);
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {COLOUR_ROLES.map((r) => (
          <label key={r.key} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-2.5 text-[13px] font-medium sm:min-h-9 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50">
            <span className="relative size-5 overflow-hidden rounded-sm border" style={{ background: colours[r.key] }}>
              <input type="color" className="absolute inset-0 cursor-pointer opacity-0" aria-label={`${r.label} colour`} value={colours[r.key]} disabled={off}
                onChange={(e) => onChange({ ...colours, [r.key]: e.target.value.toUpperCase() })} />
            </span>
            {r.label}
            <span className="font-mono text-[11.5px] font-normal text-muted-foreground">{colours[r.key].toUpperCase()}</span>
          </label>
        ))}
      </div>
      {changed.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <BusyButton size="sm" loading={saving} disabled={off && !saving} onClick={onSave}>Save colours</BusyButton>
          <BusyButton size="sm" variant="ghost" loading={false} disabled={off} onClick={onUndo}>Undo</BusyButton>
        </div>
      )}
    </>
  );
}

export function SimpleTweaks({ slug, onChanged, disabled }: SimpleTweaksProps) {
  const [data, setData] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState('');
  const [colours, setColours] = useState<RoleColours | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    setLoadError('');
    try {
      const [look, list, brand] = await Promise.all([lookApi.get(`own:${slug}`), lookApi.list(), api.get<BrandView>('/api/settings/brand')]);
      if (look.source !== 'own') throw new Error('Only a look of your own can be changed here');
      setData({ look: look as OwnDetail, catalogue: list.catalogue, fonts: list.fonts, brand });
      setColours({ ...brand.settings.colours });
    } catch (e) { setLoadError(errorMessage(e)); }
  };
  useEffect(() => { void load(); }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { for (const p of PAIRINGS) { const i = data?.fonts.find((x) => x.family === p.display); if (i) ensureFamily(i); } }, [data?.fonts]);

  const settings = useMemo(() => (data ? settingsOf(data.look.definition) : null), [data]);
  const preset: PresetCtx | null = useMemo(() => (data && settings
    ? { sections: data.catalogue.sections, fonts: data.fonts, baseline: settings, ownFonts: !!(data.brand.fonts?.display && data.brand.fonts?.body) }
    : null), [data, settings]);

  if (loadError) return <ErrorBlock message={loadError} onRetry={() => void load()} />;
  if (!data || !settings || !preset || !colours) return <div className="flex flex-col gap-3"><Skeleton className="h-24" /><Skeleton className="h-32" /></div>;
  const { look, catalogue, fonts, brand } = data;
  const off = disabled || !!busy;

  const changedLook = (next: OwnDetail) => { setData((d) => (d ? { ...d, look: next } : d)); onChanged?.(next); };

  // One choice of the look's settings (colour logic, typeface), saved at once with the weights the look then needs.
  async function pick(control: 'logic' | 'pairing', option: string) {
    const comps = look.compositions.map((c) => c.definition);
    const next = syncWeights(choose(control, option, settings!, preset!), comps, fonts);
    if (JSON.stringify(next) === JSON.stringify(settings)) return;
    setBusy(control); setError('');
    try { changedLook(await lookApi.saveSettings(look.slug, next)); } catch (e) { setError(errorMessage(e)); } finally { setBusy(''); }
  }

  async function saveColours() {
    // Never the first save of a brand: that would carry the example pack's name and words (BrandColours offers no save then).
    if (!brand.saved) { setError('Set up your brand first: its colours are saved with its name and words.'); return; }
    setBusy('colours'); setError('');
    try {
      const saved = await api.put<BrandView>('/api/settings/brand', { ...brand.settings, colours });
      setData((d) => (d ? { ...d, brand: saved } : d));
      setColours({ ...saved.settings.colours });
      toast.success('Colours saved');
      onChanged?.(look);
    } catch (e) { setError(errorMessage(e, 'These colours could not be saved.')); } finally { setBusy(''); }
  }

  async function toggle(id: string, enabled: boolean) {
    setBusy(`design:${id}`); setError('');
    try { changedLook(await lookApi.enableDesign(look.slug, id, enabled)); } catch (e) { setError(errorMessage(e)); } finally { setBusy(''); }
  }

  const logic = detect('logic', settings, preset);
  const typefaces = CONTROLS.pairing!.options(preset, settings);
  const typeface = detect('pairing', settings, preset);
  const groups = designsByKind(look.compositions, kindOrder(catalogue));
  const shown = { ...NEUTRAL_COLOURS, ...colours };

  return (
    <div className="flex flex-col gap-4">
      <Section title="Colours" hint="Your brand's colours by role. Every look draws with them.">
        <BrandColours brand={brand} colours={colours} off={off} saving={busy === 'colours'} onChange={setColours}
          onSave={() => void saveColours()} onUndo={() => setColours({ ...brand.settings.colours })} />
        <CardChoice legend="How the look uses colour" value={logic} disabled={off} onChange={(id) => void pick('logic', id)} className="grid-cols-3 max-w-md"
          options={LOGICS.map((o) => ({ id: o.id, label: o.label, preview: <ColourDiagram kind={o.id} c={shown} mix={mix} /> }))} />
      </Section>

      {typefaces.length > 0 && (
        <Section title="Typeface">
          <CardChoice legend="Typeface" value={typeface} disabled={off} onChange={(id) => void pick('pairing', id)} className="grid-cols-2 sm:grid-cols-4"
            options={typefaces.map((o) => {
              const p = PAIRINGS.find((x) => x.id === o.id);
              return {
                id: o.id, label: p ? pairingName(p) : o.label,
                preview: (
                  <span className="flex flex-col gap-0.5 rounded-[3px] bg-muted/40 px-2 py-1.5" aria-hidden="true" style={p ? { fontFamily: cardFontFamily(p.display) } : undefined}>
                    <span className="text-[24px] font-bold leading-none">Aa</span>
                    <span className="truncate text-[12px] font-bold">{o.id === OWN_FONT ? 'Your headline' : 'Fresh arrivals'}</span>
                  </span>
                ),
              };
            })} />
        </Section>
      )}

      <Section title="Designs" hint="Switched-off designs are never drawn. At least one stays on.">
        <ul className="flex flex-col divide-y rounded-md border">
          {groups.flatMap((g) => g.designs.map((c) => (
            <li key={c.id} className="px-3 py-1">
              <SwitchField label={<span className="text-[13px]"><span className="font-medium">{kindName(g.kind)}</span><span className="text-muted-foreground"> · {c.name}</span></span>}
                checked={c.enabled} disabled={off || (c.enabled && !canSwitchOff(look.compositions, c.id))} onCheckedChange={(on) => void toggle(c.id, on)} />
            </li>
          )))}
        </ul>
      </Section>

      <FormProblem error={error} />
    </div>
  );
}
