// The logo and colours part of the brand step: upload the logo (the small mark is cut from its left when it has one) or draw a simple
// pair from the name, then choose the brand's colours from the ones the logo and the website hold (a logo drawn from the name is read
// the same way, and holds only the colours it was drawn with: the step says so rather than offering them back). Uploads save at once through the
// routes of Settings, Brand (POST /api/settings/brand/logo/full and /mark) and hand the brand back to the step; the colours are the
// step's, saved with its words in one PUT /api/settings/brand.
import { useId, useRef, useState } from 'react';
import { ImageUp, Wand2 } from 'lucide-react';
import { api } from '../../api';
import { useAppInfo } from '../../app-info';
import { errorMessage } from '../../lib/errors';
import { BusyButton, FormProblem, Notice } from '@/components/kit';
import { cn } from '@/lib/utils';
import type { BrandView } from '../settings/brand-types';
import { measureLogo, simpleLogos } from '../settings/logo-tools';
import { coloursBeyond, coloursOfImage, guessRoles, type Colours } from '@/lib/logo-colours';
import { markFromLogo } from './logo-mark';
import { SuggestedNote } from './parts';

const ROLES: Array<{ key: keyof Colours; label: string }> = [
  { key: 'primary', label: 'Main' }, { key: 'accent', label: 'Accent' }, { key: 'dark', label: 'Dark' }, { key: 'light', label: 'Light' },
];

export function Swatch({ colour, selected, onPick, label }: { colour: string; selected?: boolean; onPick?: () => void; label: string }) {
  return (
    <button type="button" onClick={onPick} aria-label={label} aria-pressed={onPick ? selected : undefined} disabled={!onPick}
      className={cn('size-9 shrink-0 rounded-md border shadow-xs outline-none transition-transform focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:size-11', onPick && 'hover:scale-105', selected && 'ring-2 ring-primary ring-offset-2 ring-offset-background')}
      style={{ background: colour }} />
  );
}

// The line under the swatches when there is something to say: what to do to see colours, or, for a logo drawn from the name, that it
// holds only the brand's own colours (its main and dark ones, and a white letter), so it has none to offer. `drawnOwn`: the logo was
// drawn here and holds no other colour.
export function colourHint({ offered, drawnOwn }: { offered: number; drawnOwn: boolean }): string | null {
  if (drawnOwn) {
    return `Your logo was drawn in your own main and dark colours, so it has no others to offer.${offered ? '' : ' Read your website or upload your own logo to see more colours here.'}`;
  }
  return offered ? null : 'Upload your logo or read your website to see its colours here.';
}

// What a logo drawn from the name offers, against the brand's colours as they are now: the colours it holds beyond them and its white letter
// (none while the colours are the ones it was drawn with; its old main or dark colour once the person picks another), and whether it
// therefore holds only the brand's own colours.
export function drawnLogoColours(found: string[], colours: Colours): { fromLogo: string[]; drawnOwn: boolean } {
  const fromLogo = coloursBeyond(found, [...Object.values(colours), '#FFFFFF']);
  return { fromLogo, drawnOwn: !fromLogo.length };
}

export function LogoColours({ view, onView, site, colours, onColours, onUploaded }: {
  view: BrandView;
  onView: (v: BrandView) => void;
  // The website's colours, read on this step (by the AI's suggestion or without it).
  site: string[];
  colours: Colours;
  onColours: (c: Colours) => void;
  onUploaded: () => Promise<void>;
}) {
  const appInfo = useAppInfo();
  const markId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [bust, setBust] = useState(0);
  // the colours read from an uploaded logo, or from one drawn from the name here (`drawn`, judged against the colours as they are now)
  const [fromUpload, setFromUpload] = useState<string[]>([]);
  const [drawn, setDrawn] = useState<string[] | null>(null);
  const [guessed, setGuessed] = useState(false);
  const [touched, setTouched] = useState<Set<keyof Colours>>(new Set());
  const [role, setRole] = useState<keyof Colours>('primary');
  const [needMark, setNeedMark] = useState(false);
  const v = view;

  async function send(which: 'full' | 'mark', file: Blob, name: string, pos?: { wordmarkFrom: number; markGap: number }) {
    const q = pos ? `?wordmarkFrom=${pos.wordmarkFrom}&markGap=${pos.markGap}` : '';
    const form = new FormData();
    form.set('file', file, name);
    onView(await api.upload<BrandView>(`/api/settings/brand/logo/${which}${q}`, form));
  }
  const done = async () => { setBust((n) => n + 1); appInfo.reload(); await onUploaded(); };

  // Colours the logo holds: offered as swatches, and a first guess fills the roles nobody chose yet on this screen.
  async function readColours(file: Blob) {
    const found = await coloursOfImage(file).catch(() => [] as string[]);
    setFromUpload(found);
    setDrawn(null);
    if (!found.length) return;
    const guess = guessRoles(found, v.settings.colours);
    const out = { ...colours };
    for (const r of ROLES) if (!touched.has(r.key)) out[r.key] = guess[r.key];
    onColours(out);
    setGuessed(true);
  }

  async function upload(file: File) {
    setBusy('upload'); setError(''); setNeedMark(false);
    try {
      const pos = await measureLogo(file);
      await send('full', file, file.name || 'logo.png', { wordmarkFrom: pos.wordmarkFrom, markGap: pos.markGap });
      const cut = await markFromLogo(file, pos.wordmarkFrom, pos.markGap).catch(() => null);
      if (cut) await send('mark', cut, 'mark.png');
      else setNeedMark(true);
      await readColours(file);
      await done();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy('');
    }
  }

  async function uploadMark(file: File) {
    setBusy('mark'); setError('');
    try { await send('mark', file, file.name || 'mark.png'); setNeedMark(false); await done(); } catch (err) { setError(errorMessage(err)); } finally { setBusy(''); }
  }

  async function draw() {
    setBusy('draw'); setError(''); setNeedMark(false);
    try {
      const made = await simpleLogos(v.settings.name, { primary: colours.primary, dark: colours.dark });
      await send('mark', made.mark, 'mark.png');
      await send('full', made.full, 'logo.png', { wordmarkFrom: made.wordmarkFrom, markGap: made.markGap });
      // read like an uploaded logo; what it holds beyond the colours it was drawn with (and its white letter) is offered, and no role is
      // guessed from it: it would only give the brand its own colours back
      setDrawn(await coloursOfImage(made.full).catch(() => [] as string[]));
      setGuessed(false);
      await done();
    } catch (err) {
      setError(errorMessage(err, 'The logo could not be drawn.'));
    } finally {
      setBusy('');
    }
  }

  const pick = (c: string) => { onColours({ ...colours, [role]: c }); setTouched(new Set(touched).add(role)); };
  const hasLogo = !!v.logos.full;
  const fromDrawn = drawn ? drawnLogoColours(drawn, colours) : null;
  const fromLogo = fromDrawn ? fromDrawn.fromLogo : fromUpload;
  const drawnOwn = !!fromDrawn?.drawnOwn;
  const offered = [...new Set([...fromLogo, ...site])];
  const roleName = ROLES.find((r) => r.key === role)!.label.toLowerCase();
  const hint = colourHint({ offered: offered.length, drawnOwn });

  return (
    <section aria-labelledby="logo-title" className="flex flex-col gap-4 border-t pt-4">
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="logo-title" className="text-[14px] font-semibold">Logo</h2>
          <p className="text-[12.5px] text-muted-foreground">A PNG with a transparent background works best. Images are made once a logo is here.</p>
        </div>
        {hasLogo && (
          <div className="flex flex-wrap items-center gap-4 rounded-lg border bg-[repeating-conic-gradient(#0000000a_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] p-4">
            <img src={`${v.logos.full}?b=${bust}`} alt={`${v.settings.name} logo`} className="h-14 max-w-full object-contain" />
            {v.logos.mark && <img src={`${v.logos.mark}?b=${bust}`} alt={`${v.settings.name} mark`} className="size-14 object-contain" />}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileRef} type="file" accept="image/png" className="sr-only" aria-label="Logo file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
          <BusyButton type="button" className="max-sm:min-h-11" variant="outline" loading={busy === 'upload'} disabled={!!busy && busy !== 'upload'} onClick={() => fileRef.current?.click()}>
            <ImageUp aria-hidden="true" />{hasLogo ? 'Upload another logo' : 'Upload your logo'}
          </BusyButton>
          <BusyButton type="button" variant="ghost" className="max-sm:min-h-11" loading={busy === 'draw'} disabled={!!busy && busy !== 'draw'} onClick={() => void draw()}>
            <Wand2 aria-hidden="true" />Draw one from the name
          </BusyButton>
        </div>
        {hasLogo && <p className="text-[12.5px] text-muted-foreground" role="status">Saved. Posts use it from now on.</p>}
        {needMark && (
          <Notice tone="info" title="Add the small mark too">
            This logo has no separate symbol to cut out. Upload a square mark for small places, or draw one from the name.
            <span className="mt-2 flex flex-wrap gap-2">
              <label htmlFor={markId} className="inline-flex h-8 cursor-pointer items-center rounded-md border bg-background px-3 text-[13px] font-medium hover:bg-accent max-sm:min-h-11">
                {busy === 'mark' ? 'Uploading...' : 'Upload a mark'}
              </label>
              <input id={markId} type="file" accept="image/png" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void uploadMark(f); }} />
            </span>
          </Notice>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-[14px] font-semibold">Colours</h2>
          {offered.length > 0 && <span className="text-[12.5px] text-muted-foreground">Found {offered.length}{fromLogo.length && site.length ? ' in your logo and website' : fromLogo.length ? ' in your logo' : ' on your website'}</span>}
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">Which colour to set</legend>
          <div className="flex flex-wrap gap-2">
            {ROLES.map((r) => (
              <label key={r.key} className={cn('flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-2.5 text-[13px] font-medium sm:min-h-9 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50', role === r.key ? 'border-primary bg-accent' : 'hover:bg-muted/60')}>
                <input type="radio" name="setup-colour-role" className="sr-only" checked={role === r.key} onChange={() => setRole(r.key)} />
                <span className="size-4 rounded-sm border" style={{ background: colours[r.key] }} aria-hidden="true" />
                {r.label}
                <span className="font-mono text-[11.5px] font-normal text-muted-foreground">{colours[r.key].toUpperCase()}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-col gap-1.5">
          <p className="text-[12.5px] text-muted-foreground">Pick a colour for <span className="font-medium text-foreground">{roleName}</span>:</p>
          <div className="flex flex-wrap gap-2">
            {offered.map((c) => <Swatch key={c} colour={c} selected={colours[role].toLowerCase() === c.toLowerCase()} onPick={() => pick(c)} label={`Use ${c} as the ${roleName} colour${fromLogo.includes(c) ? ' (from the logo)' : ' (from the website)'}`} />)}
            <label className="relative flex size-9 cursor-pointer items-center justify-center rounded-md border border-dashed text-[11px] text-muted-foreground hover:bg-muted/60 max-sm:size-11 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50" title="Another colour">
              <span aria-hidden="true">+</span>
              <input type="color" className="absolute inset-0 cursor-pointer opacity-0" aria-label="Choose another colour" value={colours[role]} onChange={(e) => pick(e.target.value.toUpperCase())} />
            </label>
          </div>
          {guessed && <SuggestedNote>The colours were matched from your logo. Pick another swatch to change one.</SuggestedNote>}
          {hint && <p className="text-[12.5px] text-muted-foreground">{hint}</p>}
        </div>
      </div>
      <FormProblem error={error} />
    </section>
  );
}
