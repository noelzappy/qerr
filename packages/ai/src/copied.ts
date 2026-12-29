// Finds words copied from a fact: the vault says what is true, a post says it afresh (postcheck.ts refuses a post that does not).
import { shownWords } from '@qerr/engine/design/post-spec';

// How many words in a row, taken from a cited fact, are a copy. Words that must stay exact match but do not count towards it: a figure
// or date (any word with a digit), a name (a word the fact capitalises inside a sentence), words in quotation marks, and `exempt` phrases.
export const COPIED_WORDS = 8;

interface Word { key: string; from: number; to: number; exact: boolean }

const plain = (s: unknown): string => String(s ?? '').normalize('NFC').replace(/[‘’ʼ′`´]/g, '\'').replace(/[“”„″]/g, '"');
const WORD = /[\p{L}\p{N}]+(?:['.,-][\p{L}\p{N}]+)*/gu;

function wordsOf(text: string): Word[] {
  return [...text.matchAll(WORD)].map((m) => ({ key: m[0].toLocaleLowerCase('und'), from: m.index, to: m.index + m[0].length, exact: /\p{N}/u.test(m[0]) }));
}

// Marks as exact every word of `words` inside a match of `spans` ([from, to) in the text).
const markSpans = (words: Word[], spans: [number, number][]): void => {
  for (const w of words) if (spans.some(([a, b]) => w.from >= a && w.to <= b)) w.exact = true;
};
const quoted = (text: string): [number, number][] => [...text.matchAll(/"[^"]+"/g)].map((m) => [m.index, m.index + m[0].length]);

function markPhrase(words: Word[], phrase: string): void {
  const p = wordsOf(plain(phrase)).map((w) => w.key);
  if (!p.length) return;
  for (let i = 0; i + p.length <= words.length; i++) if (p.every((k, j) => words[i + j].key === k)) for (let j = 0; j < p.length; j++) words[i + j].exact = true;
}

/** The longest run of words of `text` that also stands in `source` and has at least `min` words that count, as `text` writes it; else null. */
export function copiedRun(text: string, source: string, { exempt = [], min = COPIED_WORDS }: { exempt?: string[]; min?: number } = {}): string | null {
  const t = plain(shownWords(plain(text))), s = plain(source);
  const a = wordsOf(t), b = wordsOf(s);
  if (a.length < min || b.length < min) return null;
  markSpans(a, quoted(t));
  for (const p of exempt) markPhrase(a, p);
  // a capital inside a sentence is a name; the first word of a sentence says nothing either way
  for (const w of b) if (/^\p{Lu}/u.test(s.slice(w.from, w.to)) && /[^\s.!?:"(]["(]?\s+$/u.test(s.slice(Math.max(0, w.from - 4), w.from))) w.exact = true;

  // the longest common run ending at each pair of words, one row at a time; `counted` is how many of its words count
  let best = { counted: min - 1, from: 0, to: 0 };
  let length = new Uint32Array(b.length + 1), counted = new Uint32Array(b.length + 1);
  for (let i = 0; i < a.length; i++) {
    const nextLength = new Uint32Array(b.length + 1), nextCounted = new Uint32Array(b.length + 1);
    for (let j = 0; j < b.length; j++) {
      if (a[i].key !== b[j].key) continue;
      const n = nextLength[j + 1] = length[j] + 1;
      const c = nextCounted[j + 1] = counted[j] + (a[i].exact || b[j].exact ? 0 : 1);
      if (c > best.counted) best = { counted: c, from: a[i - n + 1].from, to: a[i].to };
    }
    length = nextLength; counted = nextCounted;
  }
  return best.to ? t.slice(best.from, best.to).replace(/\s+/g, ' ') : null;
}
