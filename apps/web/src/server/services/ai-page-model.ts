// What a post keeps of its AI page (Post.aiPage): the page the AI wrote for its image, or why there is none. The page itself is never sent to
// a browser (AGENTS.md rule 11): people see its image and its state.
import { createHash } from 'node:crypto';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

// html: a page that passed every measurement; key: what the post said when it was written (pageKeyOf); on: whether it is the post's image, or
// the look's design is; idea: its direction in one sentence, which later images must not repeat. failed: why the last try gave no page.
export interface AiPage { html?: string; key?: string; on?: boolean; idea?: string; failed?: string[]; savedAt: string }

export function asAiPage(v: unknown): AiPage | null {
  if (!isObj(v)) return null;
  const s = (x: unknown) => (typeof x === 'string' && x ? x : undefined);
  const html = s(v.html), key = s(v.key);
  return {
    ...(html && key ? { html, key, on: v.on === true, idea: s(v.idea) } : {}),
    ...(Array.isArray(v.failed) && v.failed.length ? { failed: v.failed.filter((x): x is string => typeof x === 'string') } : {}),
    savedAt: s(v.savedAt) ?? '',
  };
}

const canon = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v) ?? 'null');

/** What a page is written for: the post's words and picture. How the look would arrange them (its design, the crop, a file name) is left out. */
export function pageKeyOf(design: unknown): string {
  const { composition: _c, variant: _v, focal: _f, zoom: _z, name: _n, networkSizes: _s, ...said } = isObj(design) ? design : {};
  return createHash('sha256').update(canon(said)).digest('hex');
}

/** The page that is the post's image now, or null when the look's design is. */
export const pageInUse = (post: { design: unknown; aiPage: unknown }): (AiPage & { html: string }) | null => {
  const p = asAiPage(post.aiPage);
  return p?.html && p.on && p.key === pageKeyOf(post.design) ? { ...p, html: p.html } : null;
};

export type AiPageState = 'on' | 'off' | 'stale' | 'failed';
/** What a person is told: the page is the image (on), was put aside for the look's design (off), was written for other words (stale), or could
 * not be made (failed, with the reasons). */
export function aiPageView(post: { design: unknown; aiPage: unknown }): { state: AiPageState; reasons: string[]; idea: string | null; savedAt: string } | null {
  const p = asAiPage(post.aiPage);
  if (!p || (!p.html && !p.failed)) return null;
  const state: AiPageState = !p.html ? 'failed' : p.key !== pageKeyOf(post.design) ? 'stale' : p.on ? 'on' : 'off';
  return { state, reasons: p.failed ?? [], idea: p.idea ?? null, savedAt: p.savedAt };
}
