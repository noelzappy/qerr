// The brand folder the tests work with, relative to the repository root: the one BRAND_DIR names when a test points it elsewhere, else
// brands/demo (core.ts brandDir, read at each call). The library takes the folder per call and never reads the environment; the tests
// pass this one explicitly.
import path from 'node:path';
import { ROOT, brandDir } from '../lib/core.ts';

export const testBrandDir = (): string => path.relative(ROOT, brandDir());
