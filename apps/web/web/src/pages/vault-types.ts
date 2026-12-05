// The shape of a vault item as the server returns it, shared by the list and the item page.
import type { VaultKind } from '../lib/labels';
import type { UsageRuleBody } from './library/rule-form';

export interface VaultItem {
  id: string;
  kind: VaultKind;
  title: string;
  body: string;
  sourceUrl: string | null;
  sourceNotes: string | null;
  recordedAt: string | null;
  status: 'confirmed' | 'unconfirmed';
  confirmedById: string | null;
  confirmedAt: string | null;
  tags: string[];
  fileName: string | null;
  contentType: string | null;
  size: number | null;
  licence: 'own' | 'licensed' | 'rights_to_confirm' | null;
  licenceNotes: string | null;
  peoplePresent: boolean;
  consentRecorded: boolean;
  createdAt: string;
  updatedAt: string;
  hasFile: boolean;
  // Picture items: 'photo' (screens too), 'cutout' or 'graphic'; tintable graphics may be recoloured; pixel size read at upload.
  role: 'photo' | 'cutout' | 'graphic';
  tintable: boolean;
  width: number | null;
  height: number | null;
  // Screens: a capture with the phone already drawn round it ('phone'), a bare phone screenshot ('phone-bare': a look's phone design draws
  // the phone round it) or a desktop screenshot; null when not known yet. Older servers leave it out.
  framing?: 'phone' | 'phone-bare' | 'desktop' | null;
  // Only on list answers asked for with withFileUrls: a signed address, null when signing failed.
  fileUrl?: string | null;
  // How the item may be used (its usage rule; null: it has none, and posts cannot use it), a fact's wording fields and a picture's
  // placements and topics. Older answers may leave them out.
  rule?: (UsageRuleBody & { updatedAt: string }) | null;
  presentation?: string;
  preferredKinds?: string[];
  mustInclude?: string[];
  mustAvoid?: string[];
  priority?: 'normal' | 'high';
  placements?: string[];
  topics?: string[];
  stale: boolean;
  staleReason: string | null;
  problems: { rights: string[]; source: string[] };
}

export const isFileKind = (kind: string) => kind === 'photo' || kind === 'screen';
