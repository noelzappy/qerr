// The engine runs a few of its own functions inside the render page as their source text (fn.toString(): the edge and colour
// readers and the photo treatment, in the page runtime and in the picture probe). A loader that compiles TypeScript with esbuild's
// keepNames, as tsx does for the web app's dev server, wraps those functions in __name(...), which the page does not have.
// This loads the engine under tsx and runs the serialized scripts in a bare context, as the page would.
import './testlib/network-guard.ts'; // first: guards a focused run too
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tsx = path.join(here, '..', '..', 'node_modules', '.bin', 'tsx');

test('the scripts the page runs work when the engine is loaded by tsx (keepNames wraps functions in __name)', () => {
  assert.ok(fs.existsSync(tsx), 'tsx is not installed (it is a dev dependency of apps/web); this test guards the __name shim and must not skip');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qerr-page-script-'));
  try {
    const file = path.join(dir, 'check.mjs');
    const url = (p) => JSON.stringify(pathToFileURL(path.join(here, p)).href);
    fs.writeFileSync(file, `import vm from 'node:vm';
const { RUNTIME } = await import(${url('lib/design/runtime.ts')});
const { PROBE_FUNCTIONS } = await import(${url('lib/design/picture-probe.ts')});
const px = (n) => new Uint8ClampedArray(n * 4).fill(180);
const regions = { top: px(64), topWidth: 16, left: px(16), right: px(16), sideWidth: 1 };
const page = vm.createContext({ window: {}, regions });
vm.runInContext(RUNTIME, page);
vm.runInContext('classifyEdge(regions); pictureEdge(regions); treatPixels(new Uint8ClampedArray(16).fill(90), { treatment: "tint", colour: [10, 20, 30], strength: 0.5 });', page);
vm.runInContext(PROBE_FUNCTIONS + '; pictureEdge(regions);', vm.createContext({ regions }));
console.log(JSON.stringify({ wrapped: RUNTIME.includes('__name(') }));
`);
    const r = spawnSync(tsx, [file], { cwd: here, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    // the loader did wrap them, so the check above is the real one
    assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), { wrapped: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
