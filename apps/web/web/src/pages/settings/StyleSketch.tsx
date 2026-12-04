// A small sketch of the brand's colours, fonts, photo treatment and logo: a dark page and a photo post. The brand's look lays out
// the real posts (Settings, Looks shows them). It is drawn in the browser from the settings and the colours the server worked out (the palette), so people
// see what a change does before they save; the real images are always made by Qerr.
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { groundColours, isDarkColour, mix, type BrandSettings, type Palette } from './brand-types';

interface Props { s: BrandSettings; palette: Palette | null; logo?: string | null; font?: string | null; className?: string; compact?: boolean }

export function StyleSketch({ s, palette, logo, font, className, compact = false }: Props) {
  const st = s.style;
  const grounds = { ...groundColours(s.colours, s.roles), ...(palette?.grounds ?? {}) };
  const ink = palette?.text.ink ?? s.roles.text.ink ?? s.colours.dark;
  const inverse = palette?.text.inverse ?? s.roles.text.inverse ?? '#ffffff';
  const mutedInv = palette?.text.mutedInv ?? mix('#ffffff', ink, 0.62);
  const primary = palette?.accents.primary ?? s.colours.primary;
  const gold = palette?.accents.gold ?? s.colours.accent;
  const colourOf = (role: string): string => ({ primary, accent: gold, ink, inverse } as Record<string, string>)[role] ?? grounds[role] ?? primary;
  const radius = s.corners === 'square' ? 1 : s.corners === 'round' ? 8 : 4;
  const family = font ? `'${font}', Inter, sans-serif` : undefined;
  const display: CSSProperties = {
    fontFamily: family, fontWeight: st.type.display.weight ?? Math.min(900, s.headlineWeight + 200), letterSpacing: '-0.03em', lineHeight: 1.05,
  };
  const labelStyle = (colour: string): CSSProperties => ({
    fontFamily: st.type.label.font === 'mono' ? 'ui-monospace, monospace' : family, fontWeight: st.type.label.weight ?? 500, letterSpacing: '0.07em',
    textTransform: 'uppercase', color: colour, fontSize: 7,
  });
  // The headline's second half, in the accent colour.
  const second = (dark: boolean): CSSProperties => ({ color: dark ? gold : primary });
  const place = st.logo === 'auto' ? 'top-left' : st.logo;
  const mark = (dark: boolean) => (
    <span className="flex items-center gap-0.5"><Logo src={logo} colour={primary} /><span className="text-[6px] font-semibold" style={{ color: dark ? inverse : ink }}>{s.name}</span></span>
  );
  const bar = (dark: boolean) => (
    <div className={cn('absolute inset-x-2 flex items-center justify-between', place.startsWith('bottom') ? 'bottom-2' : 'top-2', place.endsWith('right') && 'flex-row-reverse')}>
      {mark(dark)}
      <span className="text-[6px]" style={{ color: dark ? mutedInv : ink }}>{s.website}</span>
    </div>
  );
  const photo = (
    <Photo treatment={st.photo.treatment} strength={st.photo.strength} colour={colourOf(st.photo.colour)} shadows={colourOf(st.photo.shadows)} highlights={colourOf(st.photo.highlights)} />
  );
  const tiles: Array<{ key: string; label: string; node: ReactNode }> = [
    {
      key: 'dark', label: 'A dark page',
      node: (
        <Tile bg={grounds.dark!}>
          {bar(isDarkColour(grounds.dark!))}
          <div className="absolute inset-x-2 top-1/3 text-[13px]" style={{ ...display, color: isDarkColour(grounds.dark!) ? inverse : ink }}>Every member <span style={second(isDarkColour(grounds.dark!))}>sees every deposit.</span></div>
        </Tile>
      ),
    },
    {
      key: 'photo', label: 'A photo post',
      node: (
        <Tile bg={grounds.dark!}>
          <div className="absolute inset-0">{photo}</div>
          <div className="absolute inset-x-0 top-0 h-1/2" style={{ background: 'linear-gradient(to bottom, rgba(0,0,0,.55), transparent)' }} />
          <div className="absolute inset-x-2 top-3"><div style={{ ...labelStyle(inverse) }}>Community</div><div className="mt-1 text-[12px]" style={{ ...display, color: inverse }}>Saving together, <span style={{ color: gold }}>every week.</span></div></div>
          <div className={cn('absolute inset-x-2 bottom-2 flex items-center justify-between', place.endsWith('right') && 'flex-row-reverse')}>
            <span className="flex items-center rounded-[4px] px-1 py-0.5" style={{ background: isDarkColour(grounds.light!) ? inverse : grounds.light }}><Logo src={logo} colour={primary} /></span>
            <span style={{ ...labelStyle(inverse), textTransform: 'none', letterSpacing: '0.01em' }}>{s.website}</span>
          </div>
        </Tile>
      ),
    },
  ];
  return (
    <div className={cn('grid gap-3', 'grid-cols-2', className)} aria-label="A sketch of posts in this style">
      {tiles.map((t) => <figure key={t.key} className="m-0"><div style={{ borderRadius: radius * 1.5 }} className="overflow-hidden border">{t.node}</div><figcaption className="mt-1 text-[11.5px] text-muted-foreground">{t.label}</figcaption></figure>)}
    </div>
  );
}

function Tile({ bg, style, children }: { bg: string; style?: CSSProperties; children: ReactNode }) {
  return <div className="relative aspect-[4/5] w-full overflow-hidden" style={{ background: bg, ...style }}>{children}</div>;
}

function Logo({ src, colour }: { src?: string | null; colour: string }) {
  return src ? <img src={src} alt="" className="size-3 object-contain" /> : <span className="inline-block size-3 rounded-[2px]" style={{ background: colour }} />;
}

// A stand-in photograph (sky, buildings, awnings) under the brand's photo treatment, drawn the way Qerr's stylesheet does it.
function Photo({ treatment, strength, colour, shadows, highlights }: { treatment: string; strength: number; colour: string; shadows: string; highlights: string }) {
  const scene: CSSProperties = {
    position: 'absolute', inset: 0,
    background: 'linear-gradient(to bottom, #7fb2e5 0 38%, transparent 38%), repeating-linear-gradient(90deg, #e86a43 0 9%, #f4f1ea 9% 18%, #3b74c9 18% 27%, #f4f1ea 27% 36%), linear-gradient(to bottom, #c8b48e, #9a8b7f)',
    backgroundSize: '100% 100%, 100% 22%, 100% 100%', backgroundPosition: '0 0, 0 46%, 0 0', backgroundRepeat: 'no-repeat',
  };
  if (treatment === 'duotone') {
    return (
      <div className="absolute inset-0" style={{ background: highlights, isolation: 'isolate' }}>
        <div style={{ ...scene, filter: 'grayscale(1) contrast(1.08)', mixBlendMode: 'multiply' }} />
        <div className="absolute inset-0" style={{ background: shadows, mixBlendMode: 'lighten' }} />
      </div>
    );
  }
  return (
    <div className="absolute inset-0" style={{ isolation: 'isolate' }}>
      <div style={scene} />
      {treatment === 'tint' && <div className="absolute inset-0" style={{ background: colour, mixBlendMode: 'color', opacity: strength }} />}
      {treatment === 'overlay' && <div className="absolute inset-0" style={{ background: colour, opacity: strength }} />}
    </div>
  );
}
