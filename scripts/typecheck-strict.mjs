#!/usr/bin/env node
// node scripts/typecheck-strict.mjs
//
// Type-checks the modules listed in tsconfig.strict.json under strict settings. tsc has no per-file strictness: the
// modules those files import are part of the same program and are checked strictly too, although they are still loosely
// typed. So this runs tsc on tsconfig.strict.json and fails only on errors in the listed files.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.strict.json'), 'utf8'));
const listed = new Set(config.files.map((f) => path.normalize(f)));

let out = '';
try {
  out = execFileSync('npx', ['tsc', '-p', 'tsconfig.strict.json', '--pretty', 'false'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
  if (!/error TS\d+/.test(out)) {
    process.stderr.write(out);
    process.exit(1);
  }
}

// A diagnostic starts a line with "file(line,col): error TSnnnn"; the lines after it, indented, belong to it.
const mine = [];
let keep = false;
for (const line of out.split('\n')) {
  const m = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
  if (m) keep = listed.has(path.normalize(m[1]));
  else if (!/^\s/.test(line)) keep = false;
  if (keep) mine.push(line);
}
if (mine.length) {
  process.stdout.write(`${mine.join('\n')}\n`);
  console.error(`strict typecheck: ${mine.filter((l) => /error TS/.test(l)).length} error(s) in the strict files`);
  process.exit(1);
}
console.log(`strict typecheck: ${listed.size} files clean`);
