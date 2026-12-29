// The shapes the batch, review and schedule endpoints return. Only what the pages read is listed.
export type BatchStatus = 'draft' | 'in_review' | 'scheduled' | 'done';
export type PostStatus = 'draft' | 'approved' | 'removed';
export type RenderStatus = 'none' | 'queued' | 'rendering' | 'ok' | 'failed';

export interface BatchOwner { id: string; name: string; email: string }

export interface BatchView {
  id: string;
  name: string;
  title: string;
  timezone: string;
  defaultTime: string;
  defaultNetworks: string[];
  periodStart: string | null;
  periodEnd: string | null;
  status: BatchStatus;
  aiDrafted?: boolean;
  ownerId: string;
  owner: BatchOwner | null;
  counts: Record<string, number>;
  createdAt: string;
  updatedAt: string;
}

// What the drafter reported about an AI-drafted batch (only on the single-batch answer).
export interface AiDraftNotes {
  promptVersion?: string;
  model?: string;
  plan?: string | null;
  requested?: number;
  delivered?: number;
  draftedAt?: string;
  usage?: { calls?: number; inputTokens?: number | null; outputTokens?: number | null; costUsd?: number | null };
  rejected?: Array<{ id: string | null; reasons: string[] }>;
  imageSuggestions?: Array<{ postId: string; suggestion: string }>;
  imageReasons?: Array<{ postId: string; reason: string }>;
  messages?: string[];
  pictures?: { posts?: number; of?: number; usablePhotos?: number };
  // the occasions of the period the posts were planned around, and which post took which
  seasonal?: { country?: string; occasions?: Array<{ name: string; date?: string; end?: string; kind?: string; source?: string }>; used?: Array<{ postId: string; occasion: string; date?: string }> };
  // what the drafting tools did: vault and web searches, and facts found on the web (saved unconfirmed)
  tools?: { calls?: number; searches?: Array<{ tool: string; query: string; results: number }>; vaultItemsFound?: number; foundOnTheWeb?: Array<{ id: string; title: string; sourceUrl: string; citedBy?: string[] }> };
}

// The AI's own image of a post: in use (on), kept beside the look's design (off), made for other words (stale), not made (failed), or
// refused by a check when the post was last drawn. `reasons`: why there is none, or why the last try gave none.
export interface AiPageView { state: 'on' | 'off' | 'stale' | 'failed' | 'refused'; reasons: string[]; idea: string | null; savedAt: string }

export interface PostSummary {
  id: string;
  postKey: string;
  position: number;
  title: string;
  date: string;
  time: string;
  caption: string;
  status: PostStatus;
  renderStatus: RenderStatus;
  warningCount: number;
  hasDesign: boolean;
  // the post's own design (the AI's, or one edited from it); ownDesignUsed false when a check refused it and the look's design drew the post
  aiDesigned?: boolean;
  ownDesignUsed?: boolean | null;
  hasOtherDesign?: boolean;
  aiPage?: AiPageView | null;
  mediaCount: number;
  thumbnailUrl: string | null;
}

export interface NetworkOverride {
  caption?: string;
  type?: string;
  shouldShareToFeed?: boolean;
  firstComment?: string;
  media?: string[];
}

export interface MediaView {
  rel: string;
  sha256: string;
  size: number;
  contentType: string;
  kind: 'image' | 'video';
  source: 'render' | 'upload';
  renderSize?: string;
  slide?: number | null;
  url: string | null;
}

export type DesignBlock = Record<string, unknown>;

export interface PostView {
  id: string;
  batchId: string;
  postKey: string;
  position: number;
  title: string;
  date: string;
  time: string;
  caption: string;
  // Per-network overrides, plus the networks to leave out under `skip`.
  networks: { skip?: string[] } & Record<string, NetworkOverride | string[] | undefined>;
  design: DesignBlock | null;
  media: MediaView[];
  // the post's other design (the look's, or the AI's) with its images, to compare and switch to; whether the current one is the post's own
  otherDesign?: { aiDesigned: boolean; media: MediaView[]; savedAt: string | null } | null;
  aiDesigned?: boolean;
  ownDesignUsed?: boolean | null;
  aiPage?: AiPageView | null;
  renderStatus: RenderStatus;
  renderError: string | null;
  sources: string[];
  warnings: string[];
  // the brand's named series the post belongs to, and its number in it
  series?: { id: string; number: number } | null;
  // The calendar entry (an occasion) the post is for; the usage rules of its facts, pictures and template are checked against it.
  calendarEntryId?: string | null;
  status: PostStatus;
  updatedAt: string;
}

export interface SourceView { id: string; kind: string | null; title: string | null; status: string; deletedAt: string | null }

export interface PostDetail {
  post: PostView;
  blockers: string[];
  warnings: string[];
  sources: SourceView[];
  batch: { id: string; name: string; title: string; timezone: string; status: string; ownerId: string };
  // Whether "Rewrite with AI" can start now, and if not, why.
  rewrite?: { available: boolean; reason: string | null };
}

export interface ApproveAllResult {
  approved: Array<{ id: string; postKey: string }>;
  skipped: Array<{ id: string; postKey: string; reasons: string[] }>;
}

// ---- schedule ----

export interface PlanRow {
  postId: string;
  postKey: string;
  title: string;
  network: string;
  account: string | null;
  channelId: string | null;
  dueAtLocal: string;
  dueAtUtc: string;
  action: 'create' | 'skip' | 'refuse';
  promote: boolean;
  explanation: string | null;
  warnings: string[];
  problems: string[];
  needsDraftFirst: boolean;
  willSend: boolean;
  media: number;
}

export interface Plan {
  batchId: string;
  mode: 'draft' | 'live';
  rows: PlanRow[];
  count: number;
  willSend: number;
  approvedPosts: number;
  notApproved: number;
  token: string;
  allowDirectLive?: boolean;
  // A server that notices approval went stale says so here, and marks the affected rows as not sendable.
  stale?: boolean;
  staleReason?: string | null;
}

export interface DeliveryRow {
  id: string;
  postId: string;
  postKey: string;
  title: string;
  network: string;
  account: string;
  channelId: string;
  bufferId: string | null;
  mode: 'draft' | 'live';
  status: 'created' | 'unknown' | 'failed' | 'deleted';
  bufferStatus: 'draft' | 'scheduled' | 'sent' | 'failed' | 'unknown' | null;
  dueAt: string;
  error: string | null;
  statusNote: string | null;
  lastCheckedAt: string | null;
  updatedAt: string;
}

export interface RunRecord {
  state: 'queued' | 'running' | 'done' | 'refused';
  mode: 'draft' | 'live';
  at: string;
  count?: number;
  willSend?: number;
  message?: string;
  summary?: {
    created: number; skipped: number; refused: number; failed: number; unknown: number;
    stopped: string | null;
    notAttempted: Array<{ postId: string; network: string; account: string | null }>;
  };
  log?: string[];
}

export interface DeliveriesResponse {
  batch: { id: string; name: string; status: string };
  counts: Record<string, number>;
  deliveries: DeliveryRow[];
  lastRun: RunRecord | null;
}
