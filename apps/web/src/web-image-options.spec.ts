import { describe, expect, it } from 'vitest';
import { focalXY } from '../web/src/pages/batches/editor/image-options-support';

describe('a picture\'s focal point', () => {
  it('reads a focal point written the ways the design accepts', () => {
    expect(focalXY('60% 40%')).toEqual({ x: 60, y: 40 });
    expect(focalXY('left top')).toEqual({ x: 0, y: 0 });
    expect(focalXY('center')).toEqual({ x: 50, y: 50 });
    expect(focalXY({ x: 0.6, y: 0.4 })).toEqual({ x: 60, y: 40 });
    expect(focalXY([70, 100])).toEqual({ x: 70, y: 100 });
  });
  it('does not guess a focal point set per size', () => {
    expect(focalXY({ feed: '60% 40%', wide: 'center' })).toBeNull();
    expect(focalXY('nonsense')).toBeNull();
  });
});
