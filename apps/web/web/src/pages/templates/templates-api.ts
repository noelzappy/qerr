// The calls of the Templates page (In use, Library) and the words of its update dialog, kept apart from the screens so they can be tested.
//   GET  /api/looks/in-use                        the look in use: name, origin, designs with their rules (every role; no definitions)
//   GET  /api/looks/designs/:kind                 a picture of each switched-on design of one kind of the look in use (every role), and
//                                                 `notice` when they are drawn without a logo (the company has none yet)
//   GET  /api/packs                               the listed packs, each with its latest version's looks and stored previews (every role)
//   GET  /api/packs/imports                       the company's imported looks, edited or not, with any newer version (every role)
//   POST /api/packs/:slug/versions/:v/try         a pack look drawn with the company's brand, nothing stored (owners and admins)
//   GET  /api/packs/:slug/versions/:v/looks/:id/samples
//                                                 a pack look with no stored previews drawn with the company's brand for the library,
//                                                 nothing stored (every role; library-samples.ts asks one look at a time)
//   POST /api/packs/:slug/versions/:v/import      a pack look as a draft of the company's own (owners and admins)
//   POST /api/templates/draft                    { website } a new template set drafted from the website (owners and admins)
//   POST /api/packs/imports/:slug/update          { confirm: true } a newer version of an imported look (owners and admins), only
//                                                 with the confirmation the update dialog makes (confirmUpdate)
import { api } from '../../api';
import type { UsageRuleBody } from '../library/rule-form';
import type { OwnDetail, PreviewSample } from '../settings/looks/look-types';

export interface InUseDesign {
  // null for a design of a shipped look (it has no rule of its own)
  id: string | null; kind: string; position: number; name: string; enabled: boolean; hasDraft: boolean;
  rule: (UsageRuleBody & { updatedAt?: string }) | null;
}
export interface InUseLook {
  ref: string; source: 'shipped' | 'own'; slug: string | null; name: string; origin: string; status: string; needsAttention: boolean;
  pack: { slug: string; name: string; version: number } | null;
  basedOn: { ref: string; name: string } | null; // the look a copy or a website draft started from ("Based on Clean")
  compositions: InUseDesign[];
}
export interface DesignPicture { index: number; ok: boolean; image?: string; error?: string }
export interface PackLook { id: string; name: string; description: string; kinds: Record<string, number> }
export interface PackPreview { lookId: string; kind: string; index: number; url: string }
export interface LibraryPack { slug: string; name: string; description: string; starter: boolean; version: number; publishedAt?: string; looks: PackLook[]; previews: PackPreview[] }
export interface ImportedLook {
  slug: string; name: string; status: string; pack: { slug: string; name: string }; version: number; lookId: string;
  // changed since it was imported (designs, rules, switches or settings)
  edited: boolean;
  // designs whose unpublished draft waits (an update in place puts the new version's designs there)
  waiting: number;
  updateAvailable: boolean; latestVersion: number | null;
}
export interface UpdateResult { mode: 'in-place' | 'new'; reason?: string; look: OwnDetail }

// The confirmation the update dialog makes when a person confirms it: the one way to call update. It names the look and the version the
// dialog showed, so a confirmation for one look never updates another.
export interface UpdateConfirmation { readonly slug: string; readonly version: number; readonly confirmed: true }
export const confirmUpdate = (imp: Pick<ImportedLook, 'slug' | 'latestVersion'>): UpdateConfirmation => ({ slug: imp.slug, version: imp.latestVersion ?? 0, confirmed: true });

const packPath = (slug: string, version: number) => `/api/packs/${encodeURIComponent(slug)}/versions/${version}`;

export const templatesApi = {
  inUse: () => api.get<{ look: InUseLook | null }>('/api/looks/in-use').then((r) => r.look),
  designs: (kind: string) => api.get<{ ref: string | null; designs: DesignPicture[]; superseded?: boolean; notice?: string }>(`/api/looks/designs/${encodeURIComponent(kind)}`),
  // A new draft of the template set from the website (owners and admins; the run is read at GET /api/templates/draft/:activityId)
  draft: (website: string) => api.post<{ activityId: string | null }>('/api/templates/draft', { website }),
  packs: () => api.get<{ packs: LibraryPack[] }>('/api/packs').then((r) => r.packs),
  imports: () => api.get<{ imports: ImportedLook[] }>('/api/packs/imports').then((r) => r.imports),
  tryLook: (slug: string, version: number, lookId: string, signal?: AbortSignal) =>
    api.post<{ samples: PreviewSample[]; superseded?: boolean }>(`${packPath(slug, version)}/try`, { lookId }, signal),
  packSamples: (slug: string, version: number, lookId: string) =>
    api.get<{ samples: PreviewSample[]; superseded?: boolean }>(`${packPath(slug, version)}/looks/${encodeURIComponent(lookId)}/samples`),
  importLook: (slug: string, version: number, lookId: string) => api.post<{ look: OwnDetail }>(`${packPath(slug, version)}/import`, { lookId }).then((r) => r.look),
  // Only with the update dialog's confirmation for this very look: anything else is refused here, before any request.
  update: async (imp: Pick<ImportedLook, 'slug' | 'latestVersion'>, confirmation: UpdateConfirmation | null | undefined): Promise<UpdateResult> => {
    if (!confirmation || confirmation.confirmed !== true || confirmation.slug !== imp.slug || confirmation.version !== imp.latestVersion) {
      throw new Error('An update is taken only when it is confirmed in its dialog');
    }
    return api.post<UpdateResult>(`/api/packs/imports/${encodeURIComponent(imp.slug)}/update`, { confirm: true });
  },
};

// What the update dialog says before anything happens (Call 5). An edited look is never changed: the new version comes in as a new look
// beside it. An unedited look takes the new designs as drafts, and nothing posts are drawn with changes until they are published; the
// server still makes a new look beside it when the look is in use and the version changes its settings.
// `inUse`: whether the look is the one in use, when the page knows; left out, the dialog says what happens if it is.
export function updateMessage(imp: Pick<ImportedLook, 'name' | 'edited' | 'latestVersion' | 'pack'>, inUse?: boolean): { title: string; lines: string[]; confirmLabel: string } {
  const v = `version ${imp.latestVersion ?? '?'}`;
  const title = `Update ${imp.name} to ${v}?`;
  if (imp.edited) {
    return {
      title,
      lines: [
        `You changed ${imp.name} since you imported it, so ${v} of the ${imp.pack.name} look comes in as a new look beside it.`,
        `${imp.name} stays exactly as it is, and so do the posts drawn with it.`,
      ],
      confirmLabel: 'Add the new look',
    };
  }
  return {
    title,
    lines: [
      `The designs of ${v} are added to ${imp.name} as drafts. Your posts are drawn as they are now until the drafts are checked and published.`,
      ...(inUse === undefined ? [`If ${imp.name} is in use and ${v} changes its colours or type, ${v} comes in as a new look beside it instead.`]
        : inUse ? [`${imp.name} is in use, so if ${v} changes its colours or type, ${v} comes in as a new look beside it instead.`] : []),
    ],
    confirmLabel: 'Update',
  };
}

// The designs an update in place left waiting to be published (those with a draft), by kind and name.
export function waitingDesigns(look: Pick<OwnDetail, 'compositions'>): Array<{ id: string; kind: string; name: string }> {
  return look.compositions.filter((c) => c.hasDraft).map((c) => ({ id: c.id, kind: c.kind, name: c.name }));
}

// The stored previews of one pack look, one per kind (its first design), in the kinds' order.
export function lookPreviews(pack: Pick<LibraryPack, 'previews'>, lookId: string, kinds: readonly string[]): PackPreview[] {
  return kinds.map((k) => pack.previews.filter((p) => p.lookId === lookId && p.kind === k).sort((a, b) => a.index - b.index)[0]).filter((p): p is PackPreview => !!p);
}

// Which picture of /api/looks/designs/:kind belongs to which design: the pictures are numbered among the kind's switched-on designs, in order.
export function pictureIndex(designs: ReadonlyArray<Pick<InUseDesign, 'kind' | 'enabled' | 'position'>>, design: Pick<InUseDesign, 'kind' | 'enabled' | 'position'>): number | null {
  if (!design.enabled) return null;
  return designs.filter((d) => d.kind === design.kind && d.enabled).sort((a, b) => a.position - b.position).findIndex((d) => d === design);
}
