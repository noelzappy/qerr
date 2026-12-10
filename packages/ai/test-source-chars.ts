// The source of the engine and the AI library holds no raw invisible or text-direction characters: a zero-width space, joiner or mark, a
// direction embedding, override or isolate, a word joiner or invisible operator, a byte order mark or a soft hyphen cannot be seen in an
// editor or a review, so each is written as a \u escape (a regex that strips them, a test string that carries one). Every .ts file of
// packages/engine and packages/ai is read, the dependencies left out.
import '../engine/testlib/network-guard.ts'; // first: guards a focused run too
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ROOT } from '@qerr/engine/core';

// U+00AD soft hyphen, U+061C Arabic letter mark, U+200B to U+200F (zero-width space, joiners, direction marks), U+202A to U+202E
// (embeddings and overrides), U+2060 to U+2069 (word joiner, invisible operators, isolates), U+FEFF (byte order mark)
const INVISIBLE = /[\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name.startsWith('.')) return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? tsFiles(p) : e.name.endsWith('.ts') ? [p] : [];
  });
}

test('no .ts file of the engine or the AI library holds a raw invisible or text-direction character (they are written as \\u escapes)', () => {
  const files = ['engine', 'ai'].flatMap((pkg) => tsFiles(path.join(ROOT, 'packages', pkg)));
  assert.ok(files.length > 100, `the scan reads the packages' sources (found ${files.length} files)`);
  assert.ok(files.some((f) => f.endsWith(path.join('ai', 'src', 'template-set.ts'))) && files.some((f) => f.endsWith(path.join('design', 'runtime.ts'))));
  const found: string[] = [];
  for (const f of files) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      for (const m of line.matchAll(INVISIBLE)) found.push(`${path.relative(ROOT, f)}:${i + 1}: U+${m[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);
    });
  }
  assert.deepEqual(found, []);
});
