// The sample copy of a look's previews: a cut text never ends on a word that leaves the sentence hanging.
import { describe, expect, it } from 'vitest';
import { copyFor } from './look-copy.js';

const WEAK = ['a', 'an', 'the', 'to', 'of', 'and', 'or', 'from', 'for', 'with', 'by', 'in', 'on', 'at', 'is', 'it', 'its', 'how', 'who', 'that', 'this', 'every', 'before', 'we', 'i', 'you', 'they', 'he', 'she', 'our', 'your', 'their', 'my'];

describe('sample copy', () => {
  it('never ends a cut text on a joining word or a pronoun', () => {
    const kinds: Array<[string, string]> = [['quote', 'quote'], ['statement', 'sub'], ['statement', 'label'], ['event', 'meta']];
    for (const [kind, field] of kinds) {
      for (let max = 12; max <= 200; max++) {
        for (const fill of [undefined, 0.3, 0.5, 0.7, 1]) {
          const variant = { index: 0, fields: { [field]: { required: true, max } }, accepts: [] } as unknown as Parameters<typeof copyFor>[1];
          const text = copyFor(kind, variant, 'sample', fill === undefined ? {} : { fill })[field];
          expect(typeof text).toBe('string');
          const words = String(text).split(' ');
          if (words.length <= 2) continue; // too short to cut: the copy keeps its first two words whatever they are
          const last = words.pop()!.toLowerCase().replace(/[^a-z]/g, '');
          expect(WEAK, `${field} at ${max} chars, fill ${fill}: "${text}"`).not.toContain(last);
        }
      }
    }
  });
});
