// The brand folder the AI tests work with: the one BRAND_DIR names (relative to `root`) when a test points it elsewhere, else
// brands/demo, read at each call. The library takes the folder per call (`brandDir`) and never reads the environment; these helpers
// pass this one explicitly, so the tests that switch packs keep doing it in one place.
import path from 'node:path';
import { ROOT, brandDir } from '@qerr/engine/core';
import { validateBatch as validateBatchFor } from '@qerr/engine/batch';
import { createAI as createLibraryAI } from '../src/index.ts';
import { loadPrompt as loadLibraryPrompt } from '../src/prompts.ts';

export const testBrandDir = (root: string = ROOT): string => path.relative(root, brandDir({ root }));

// createAI whose every task gets the test brand folder unless its input names one.
export function createAI(options: any = {}): any {
  const ai = createLibraryAI(options);
  const root = options.root ?? ROOT;
  return Object.fromEntries(Object.entries(ai).map(([name, fn]: [string, any]) => [name, name === 'spentUsd' ? fn : (input: any = {}) => fn({ brandDir: testBrandDir(root), ...input })]));
}

export const loadPrompt = (name: string, options: any = {}) => loadLibraryPrompt(name, { brandDir: testBrandDir(options.root ?? ROOT), ...options });

export const validateBatch = (raw: unknown, options: any = {}) => validateBatchFor(raw, { brandDir: testBrandDir(options.root ?? ROOT), ...options });
