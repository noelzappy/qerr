// The packages run TypeScript through Node's type stripping, which cannot run an enum, a namespace or a parameter property.
// tsconfig.base.json sets erasableSyntaxOnly; this proves the setting is on by type-checking a file that breaks it.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

test('tsc refuses syntax that type stripping cannot erase', () => {
  const r = spawnSync('npx', ['tsc', '-p', 'testlib/erasable-check', '--noEmit'], { cwd: here, encoding: 'utf8' });
  assert.notEqual(r.status, 0, 'tsc accepted an enum');
  assert.match(r.stdout, /erasableSyntaxOnly/);
});
