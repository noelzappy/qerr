// node --test   scripts/typecheck-strict.ts must fail on a config problem (a listed file that is missing, an unknown option),
// not only on type errors inside the listed files, and pass for the real strict configs.
import '../packages/engine/testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const script = path.join(root, 'scripts', 'typecheck-strict.ts');

function run(config: string) {
  const r = spawnSync(process.execPath, [script, config], { cwd: root, encoding: 'utf8' });
  return { code: r.status, text: `${r.stdout}${r.stderr}` };
}

function scratch(extra: Record<string, unknown>, files: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-strict-'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'ok.ts'), 'export const x: number = 1;\n');
  const config = path.join(dir, 'tsconfig.json');
  fs.writeFileSync(config, JSON.stringify({
    extends: path.join(root, 'tsconfig.base.json'),
    compilerOptions: { strict: true, types: [], ...extra },
    files: files.map((f) => path.join(dir, f)),
  }));
  return { dir, config };
}

test('a clean scratch config passes (the harness itself works)', () => {
  const s = scratch({}, ['ok.ts']);
  try { const r = run(s.config); assert.equal(r.code, 0, r.text); } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a config that lists a missing file fails', () => {
  const s = scratch({}, ['ok.ts', 'nope.ts']);
  try {
    const r = run(s.config);
    assert.notEqual(r.code, 0, r.text);
    assert.match(r.text, /nope\.ts/);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a config with an unknown compiler option fails', () => {
  const s = scratch({ notARealOption: true }, ['ok.ts']);
  try {
    const r = run(s.config);
    assert.notEqual(r.code, 0, r.text);
    assert.match(r.text, /TS5023|notARealOption/);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('the real strict configs pass', () => {
  for (const c of ['tsconfig.strict.json', 'packages/ai/tsconfig.strict.json']) {
    const r = run(c);
    assert.equal(r.code, 0, r.text);
  }
});
