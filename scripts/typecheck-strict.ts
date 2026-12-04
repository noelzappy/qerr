#!/usr/bin/env node
// node scripts/typecheck-strict.ts [tsconfig]   (default tsconfig.strict.json; e.g. packages/ai/tsconfig.strict.json)
//
// Type-checks the modules a strict tsconfig lists (its `files`) under its strict settings. tsc has no per-file strictness: the
// modules those files import are part of the same program and are checked strictly too, although they are still loosely typed.
// So this runs tsc on the config and fails only on errors in the listed files. Paths are relative to the repository root.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configArg = process.argv[2] ?? 'tsconfig.strict.json';
const configPath = path.resolve(root, configArg);
const config = JSON.parse(readFileSync(configPath, 'utf8')) as { files?: string[] };
const listed = new Set((config.files ?? []).map((f) => path.relative(root, path.resolve(path.dirname(configPath), f))));
if (!listed.size) { console.error(`${configArg} lists no files`); process.exit(2); }

let out = '';
try {
  out = execFileSync('npx', ['tsc', '-p', path.relative(root, configPath), '--pretty', 'false'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  const err = e as { stdout?: string; stderr?: string };
  out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
  if (!/error TS\d+/.test(out)) { process.stderr.write(out); process.exit(1); }
}

// A diagnostic starts a line with "file(line,col): error TSnnnn" (the file relative to the root); the indented lines after it belong to it.
const mine: string[] = [];
let keep = false;
for (const line of out.split('\n')) {
  const m = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
  if (m) keep = listed.has(path.normalize(m[1]));
  else if (!/^\s/.test(line)) keep = false;
  if (keep) mine.push(line);
}
if (mine.length) {
  process.stdout.write(`${mine.join('\n')}\n`);
  console.error(`strict typecheck (${configArg}): ${mine.filter((l) => /error TS/.test(l)).length} error(s) in the strict files`);
  process.exit(1);
}
console.log(`strict typecheck (${configArg}): ${listed.size} files clean`);
