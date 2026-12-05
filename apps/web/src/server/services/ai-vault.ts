// The vault as the AI library sees it, and the way back from the pictures it chose to vault photos.
//
// The library knows items as { id, kind, title, body, status, file?, license?, identifiable?, consent?, stale? } and, when
// a post uses a picture, writes the item's `file` into the design's `image`. The app has no file path for a vault photo
// (it lives in the private bucket), so each photo is offered with a made-up path under design/assets/photos named after
// its id. After drafting, every design that carries such a path gets `vaultItemId` instead, which is how the render job
// finds the real file (it copies it from the bucket next to the render).
import type { VaultItem } from '@prisma/client';
import path from 'node:path';
import { framingOfItem } from './screen-framing.js';
import { rightsProblems, sourceProblems, staleInfo, type RuleWindow } from './vault-rules.js';

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const SYNTHETIC = /^design\/assets\/photos\/vault-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:jpe?g|png|webp|gif)$/i;

const extOf = (item: Pick<VaultItem, 'fileName' | 'contentType'>): string => {
  const fromName = path.extname(item.fileName ?? '').toLowerCase();
  if (IMAGE_EXT.has(fromName)) return fromName;
  return ({ 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' } as Record<string, string>)[item.contentType ?? ''] ?? '.jpg';
};

const syntheticPhotoPath = (item: Pick<VaultItem, 'id' | 'fileName' | 'contentType'>): string => `design/assets/photos/vault-${item.id}${extOf(item)}`;

// The AI library's kind names use hyphens; the app's use underscores.
const kindForAi = (kind: string): string => kind.replace(/_/g, '-');
export const kindFromAi = (kind: string): string => kind.replace(/-/g, '_');

// Whether the AI may be offered an item at all: confirmed by a person, not deleted, not out of date (sourceProblems) and, for a
// photo or screen, with a file and its rights settled (rightsProblems). This is the rule that gates an approved post, so a draft
// never starts from something the approval would refuse. The AI library applies the same rule to what it is sent
// (packages/ai vault.ts unusableReason) and rejects a post that cites or pictures anything else.
// Cut-outs and graphics are not ordinary pictures: only role 'photo' (and facts, which have it by default) is offered for now.
// The item comes with its usage rule (`include: { rule: true }`): a window rule's end makes it stale.
export type VaultItemWithRule = VaultItem & { rule: RuleWindow | null };
export const usableForAi = (item: VaultItemWithRule, now: Date): boolean => item.role === 'photo' && sourceProblems(item, item.rule, { now }).length === 0 && rightsProblems(item).length === 0;

// What the AI is sent: only the usable items, in the library's shape. Unconfirmed items, research findings included, never go.
export const vaultListForAi = (items: VaultItemWithRule[], now: Date): Json[] => items.filter((i) => usableForAi(i, now)).map((i) => vaultForAi(i, now));

export function vaultForAi(item: VaultItemWithRule, now: Date): Json {
  const isFile = item.kind === 'photo' || item.kind === 'screen';
  const stale = staleInfo(item, item.rule, now).stale;
  // When an item may be used (its window and the rest of its usage rule) reaches the library in the draft's `rules`, not here; a window
  // that has ended still shows as `stale`. A fact carries the team's guidance for the drafter.
  return {
    id: item.id, kind: kindForAi(item.kind), title: item.title, body: item.body, status: item.status,
    sourceUrl: item.sourceUrl, recordedAt: item.recordedAt?.toISOString() ?? null,
    tags: item.tags, stale,
    ...(isFile ? {} : { presentation: item.presentation, preferredKinds: item.preferredKinds, priority: item.priority }),
    ...(isFile && item.fileKey && !item.deletedAt
      ? { file: syntheticPhotoPath(item), ...(item.kind === 'screen' && framingOfItem(item) ? { framing: framingOfItem(item) } : {}), identifiable: item.peoplePresent, consent: item.consentRecorded, ...(rightsProblems(item).length ? { rightsToConfirm: true } : {}) }
      : {}),
  };
}

// Turns the made-up photo paths in a drafted design (its carousel pages, and the gallery pictures and avatar of a post or
// post page) into `vaultItemId`. Returns the design and the ids it uses. Any other picture path is left alone: the app's own
// design check decides about it.
export function linkVaultPhotos(design: unknown): { design: unknown; photoIds: string[] } {
  const ids = new Set<string>();
  const walk = (node: Json): Json => {
    const out: Json = { ...node };
    const m = typeof out.image === 'string' ? SYNTHETIC.exec(out.image) : null;
    if (m) { out.vaultItemId = m[1]!.toLowerCase(); ids.add(m[1]!.toLowerCase()); }
    if (Array.isArray(out.pages)) out.pages = out.pages.map((p) => (isObj(p) ? walk(p) : p));
    if (out.template === 'post' && Array.isArray(out.gallery)) out.gallery = out.gallery.map((g) => (isObj(g) ? walk(g) : g));
    if (out.template === 'post' && isObj(out.avatar)) out.avatar = walk(out.avatar);
    return out;
  };
  return { design: isObj(design) ? walk(design) : design, photoIds: [...ids] };
}
