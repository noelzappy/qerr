// Three.js as one classic script that defines the global THREE, for the pages the AI writes (packages/engine/lib/design/ai-page.ts). Those
// pages can load nothing, and the package (pinned in package.json) ships only modules, so its two files are joined here once per process.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const FROM_CORE = String.raw`from\s*['"]\./three\.core\.js['"];?`;
// "a, b as c" as the inside of an object: of a destructuring (`taken`) or of a literal.
const names = (list: string, taken: boolean) => list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const [a, b] = s.split(/\s+as\s+/); return b ? (taken ? `${a}: ${b}` : `${b}: ${a}`) : a; }).join(', ');

export function joinThree(core: string, main: string): string {
  const coreBody = core.replace(/^export\s*\{([^}]*)\};?\s*$/m, (_, l: string) => `return { ${names(l, false)} };`);
  let fromCore = '';
  const mainBody = main
    .replace(new RegExp(String.raw`^import\s*\{([^}]*)\}\s*${FROM_CORE}`, 'gm'), (_, l: string) => `const { ${names(l, true)} } = core;`)
    .replace(new RegExp(String.raw`^export\s*\{([^}]*)\}\s*${FROM_CORE}`, 'gm'), (_, l: string) => { fromCore = l.split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const [a, b = a] = s.split(/\s+as\s+/); return `${b}: core.${a}`; }).join(', '); return ''; })
    .replace(/^export\s*\{([^}]*)\};?\s*$/m, (_, l: string) => `return { ${fromCore}, ${names(l, false)} };`);
  if (/^(?:import|export)\b/m.test(coreBody) || /^(?:import|export)\b/m.test(mainBody)) throw new Error('Three.js has changed its build files: see renderer/three.ts');
  return `var THREE = ((core) => {${mainBody}\n})((() => {${coreBody}\n})());`;
}

let source: string | null = null;
export function threeSource(): string {
  if (source === null) {
    const dir = path.dirname(createRequire(import.meta.url).resolve('three'));
    source = joinThree(fs.readFileSync(path.join(dir, 'three.core.js'), 'utf8'), fs.readFileSync(path.join(dir, 'three.module.js'), 'utf8'));
  }
  return source;
}
