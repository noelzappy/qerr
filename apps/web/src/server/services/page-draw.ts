// Draws a page the AI wrote for one post, as the post's image: the page, the company's brand and the post's own words and picture go to the page
// renderer (page-renderer.ts), which measures it. The caller holds its company's turn of the render queue.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Deps } from '../deps.js';
import { loadPageRules } from '../ai.js';
import { pipelineEngine, type RenderResult } from '../engine/pipeline.js';
import { engineImport } from '../engine/root.js';
import { createPageRenderer, type AiPageInput, type AiPageResult } from './page-renderer.js';

type Json = Record<string, unknown>;
const engineRoot = async () => (await pipelineEngine()).root;
export interface PageKit { fontCss: string; families: Array<{ family: string; weights: string; italic: boolean }>; logo: AiPageInput['logo'] }
export interface PageBrand { name: string; website: string; photo?: { maxUpscale?: number; minContrast?: { headline?: number; sub?: number } } }

/** The company's brand as the engine loads it, and what a page may use of it. `words`: every word the page may show. */
export async function pageBrand(brandDir: string, words: string): Promise<{ brand: PageBrand; kit: PageKit; targets: AiPageInput['targets']; maxUpscale: number }> {
  const [{ loadBrand }, { aiPageKit }] = await Promise.all([
    engineImport<{ loadBrand(o: { root: string; dir: string }): PageBrand }>('design/brand'), engineImport<{ aiPageKit(brand: unknown, words: string): PageKit }>('design/ai-page'),
  ]);
  const brand = loadBrand({ root: await engineRoot(), dir: brandDir }), min = brand.photo?.minContrast;
  return { brand, kit: aiPageKit(brand, words), targets: { large: Math.max(3, min?.headline ?? 3), body: Math.max(3, min?.sub ?? 4.5) }, maxUpscale: brand.photo?.maxUpscale ?? 1.3 };
}

/** The post's picture as a data: URI, checked by the engine as any picture of a design. `design.image` is a path inside the repository. */
export async function pagePicture(design: Json): Promise<Record<string, string>> {
  if (typeof design.image !== 'string' || !design.image) return {};
  const { readImage } = await engineImport<{ readImage(file: string, o: { root: string }): string }>('design/assets');
  return { picture: readImage(design.image, { root: await engineRoot() }) };
}

export async function drawPage(deps: Pick<Deps, 'config'>, { html, design, brandDir }: { html: string; design: Json; brandDir: string }): Promise<AiPageResult> {
  const { pageWords } = await loadPageRules();
  const { brand, kit, targets, maxUpscale } = await pageBrand(brandDir, JSON.stringify(design));
  return createPageRenderer(deps.config)({ html, fontCss: kit.fontCss, logo: kit.logo, pictures: await pagePicture(design), words: pageWords(design, brand), targets, maxUpscale });
}

/** The same, with the image written to `outDir` as the look's renderer would write it: one JPG in the feed size. */
export async function drawPostPage(deps: Pick<Deps, 'config'>, o: { html: string; design: unknown; brandDir: string; outDir: string }): Promise<{ problems: string[]; result: RenderResult | null }> {
  const r = await drawPage(deps, { ...o, design: o.design as Json });
  if (!r.ok || !r.jpeg) return { problems: r.problems.length ? r.problems : ['it could not be drawn'], result: null };
  await fs.mkdir(o.outDir, { recursive: true });
  const file = 'ai-page.jpg', abs = path.join(o.outDir, file);
  await fs.writeFile(abs, r.jpeg);
  return { problems: [], result: { ok: true, files: [{ size: 'feed', slide: null, file, abs, w: 1080, h: 1350 }], warnings: [], notes: [] } };
}
