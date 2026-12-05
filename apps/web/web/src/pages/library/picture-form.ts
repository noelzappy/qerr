// A picture's page form as plain data (LibraryItemPage): the form, the stored picture as the form, and the request body of a save.
import type { VaultItem } from '../vault-types';
import type { Licence, PictureKind, PictureRole } from './util';

export interface Form { kind: PictureKind; role: PictureRole; title: string; body: string; sourceUrl: string; licence: Licence; licenceNotes: string; peoplePresent: boolean; consentRecorded: boolean; tintable: boolean; tags: string[]; placements: string[]; topics: string[] }

export const toForm = (i: VaultItem): Form => ({
  kind: i.kind === 'screen' ? 'screen' : 'photo', role: i.role, title: i.title, body: i.body, sourceUrl: i.sourceUrl ?? '', licence: i.licence ?? '',
  licenceNotes: i.licenceNotes ?? '', peoplePresent: i.peoplePresent, consentRecorded: i.consentRecorded, tintable: i.tintable, tags: i.tags,
  placements: i.placements ?? [], topics: i.topics ?? [],
});

const payload = (f: Form) => ({
  kind: f.kind, title: f.title.trim(), body: f.body.trim(), sourceUrl: f.sourceUrl.trim() || null, licence: f.licence || null,
  licenceNotes: f.licenceNotes.trim() || null, peoplePresent: f.peoplePresent, consentRecorded: f.peoplePresent && f.consentRecorded, tintable: f.tintable, tags: f.tags,
});

// A graphic or cut-out has no kind to choose, and only a graphic is ever recoloured. The role is sent only when it changes (the
// server then checks the file suits it).
// Where a picture may be drawn (placements) and the topics a post must carry for it are rules: they are sent only by an owner or admin
// and only when they changed, so picking "Behind text" alone sends `placements: ['background']` and nothing else about the rules.
export const payloadFor = (f: Form, was: Pick<VaultItem, 'role' | 'placements' | 'topics'>, canEditRules: boolean) => {
  const p: Record<string, unknown> = payload(f);
  if (f.role !== was.role) p.role = f.role;
  if (f.role !== 'photo') delete p.kind;
  if (f.role !== 'graphic') delete p.tintable;
  if (canEditRules) {
    if (JSON.stringify(f.placements) !== JSON.stringify(was.placements ?? [])) p.placements = f.placements;
    if (JSON.stringify(f.topics) !== JSON.stringify(was.topics ?? [])) p.topics = f.topics;
  }
  return p;
};
