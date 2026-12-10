// The weights a font file really has, read from the file itself (font-cmap.ts fontTables): a variable font's `wght` axis (its `fvar`
// table: the axis's lightest and heaviest values), or a static font's one weight (`usWeightClass` in its `OS/2` table). Neither table is
// ever transformed in a woff2 file, so nothing is rebuilt. Pure; throws on a file it cannot read, which a caller reports as a problem.
//
//   fontWeightRange(bytes) -> [lightest, heaviest], whole numbers from 1 to 1000
import { fontTables } from './font-cmap.ts';

const fixed = (b: Buffer, at: number) => b.readInt32BE(at) / 65536;

// The `wght` axis of an fvar table: [min, max], or null when the font has no weight axis.
function wghtAxis(fvar: Buffer): [number, number] | null {
  if (fvar.length < 16) throw new Error('font: the fvar table is cut short');
  const axesAt = fvar.readUInt16BE(4), count = fvar.readUInt16BE(8), size = fvar.readUInt16BE(10);
  if (size < 20) throw new Error('font: the fvar table has axis records too short to read');
  for (let i = 0; i < count; i += 1) {
    const r = axesAt + i * size;
    if (r + 20 > fvar.length) throw new Error('font: the fvar table is cut short');
    if (fvar.toString('latin1', r, r + 4) !== 'wght') continue;
    const min = fixed(fvar, r + 4), max = fixed(fvar, r + 12);
    if (!(min >= 1 && max <= 1000 && min <= max)) throw new Error('font: the weight axis is out of range');
    // the whole weights inside the axis: a weight the file cannot draw is never counted as one it has
    return [Math.ceil(min), Math.floor(max)];
  }
  return null;
}

export function fontWeightRange(bytes: Buffer | Uint8Array): [number, number] {
  const t = fontTables(bytes, ['fvar', 'OS/2']);
  const axis = t.fvar ? wghtAxis(t.fvar) : null;
  if (axis) return axis;
  const os2 = t['OS/2'];
  if (!os2) throw new Error('font: no OS/2 table to read its weight from');
  if (os2.length < 6) throw new Error('font: the OS/2 table is cut short');
  const w = os2.readUInt16BE(4);
  if (!(w >= 1 && w <= 1000)) throw new Error('font: its weight class is out of range');
  return [w, w];
}
