// The engine keeps a "state" (what was sent where) in a file. Here it lives in the Delivery table: these functions
// build the engine's state from Delivery rows and write changes back, one row per post and network.
import { Prisma, type Delivery } from '@prisma/client';
import type { Deps } from '../deps.js';
import type { EngineItem, EngineRecord, EngineState } from '../engine/pipeline.js';
import { dbFor, type CompanyScope } from '../scope.js';

const UNKNOWN_PREFIX = 'unknown, check Buffer';
const NOT_CREATED = 'Buffer refused it, so nothing was created';

export type DeliveryWithPostKey = Delivery & { post: { postKey: string } };

// Rows that count as "already sent or maybe sent": the delivery reached Buffer, or its answer was not clear (`unknown`). A failed
// row never created anything and a deleted one is gone from Buffer, so a later send treats both as not sent. The one test of
// "reached Buffer": the send plan, a post's removal, the batch's settings lock, the status sweep and the usage count use it.
export const REACHED_BUFFER: readonly string[] = Object.freeze(['created', 'unknown']);
export const reachedBuffer = (status: string): boolean => REACHED_BUFFER.includes(status);

function recordOf(d: Delivery): EngineRecord {
  const rec: EngineRecord = {
    account: d.account,
    channelId: d.channelId,
    mode: d.mode as 'draft' | 'live',
    dueAt: d.dueAt.toISOString(),
    hash: d.hash,
    at: d.updatedAt.toISOString(),
    status: d.status as 'created' | 'unknown',
  };
  if (d.bufferId) rec.bufferId = d.bufferId;
  if (Array.isArray(d.previous)) rec.previous = d.previous as EngineRecord['previous'];
  if (d.status === 'unknown' && d.error) rec.error = d.error;
  return rec;
}

export function stateFromDeliveries(batchName: string, deliveries: DeliveryWithPostKey[]): EngineState {
  const state: EngineState = { batch: batchName, posts: {} };
  for (const d of deliveries) {
    if (!reachedBuffer(d.status)) continue;
    (state.posts[d.post.postKey] ??= {})[d.network] = recordOf(d);
  }
  return state;
}

const bufferStatusOf = (rec: EngineRecord): 'draft' | 'scheduled' | 'unknown' => (rec.status === 'unknown' ? 'unknown' : rec.mode === 'live' ? 'scheduled' : 'draft');

// Writes every record that changed since it was last written. The engine calls saveState() before each create (the in-flight
// record) and after each Buffer answer, and awaits it: saveNow() writes and waits, and throws if any write failed, so a create is
// never sent before its in-flight record is stored. save() only queues; flush() waits for everything queued.
export function createPersister(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, ctx: { state: EngineState; postIds: Map<string, string>; items: Map<string, EngineItem> }) {
  const written = new Map<string, string>();
  for (const [postKey, byNetwork] of Object.entries(ctx.state.posts)) for (const [network, rec] of Object.entries(byNetwork)) written.set(`${postKey}|${network}`, JSON.stringify(rec));
  let chain: Promise<void> = Promise.resolve();
  let failure: unknown;

  async function writeChanged(): Promise<void> {
    // A record the engine took back (Buffer clearly created nothing after the in-flight record was written): the row it wrote
    // ends as failed, which no later plan counts as sent. Only a row still in that in-flight state is changed.
    for (const key of [...written.keys()]) {
      const [postKey, network] = key.split('|') as [string, string];
      if (ctx.state.posts[postKey]?.[network]) continue;
      const postId = ctx.postIds.get(postKey);
      if (postId) {
        await dbFor(deps, scope).delivery.updateMany({
          where: { postId, network, status: 'unknown' },
          data: { status: 'failed', bufferStatus: null, bufferId: null, error: NOT_CREATED, statusNote: 'Buffer did not create it. It can be sent again', lastCheckedAt: null },
        });
      }
      written.delete(key);
    }
    for (const [postKey, byNetwork] of Object.entries(ctx.state.posts)) {
      for (const [network, rec] of Object.entries(byNetwork)) {
        const key = `${postKey}|${network}`;
        const sig = JSON.stringify(rec);
        if (written.get(key) === sig) continue;
        const postId = ctx.postIds.get(postKey);
        const item = ctx.items.get(key);
        if (!postId) continue;
        const data = {
          account: rec.account ?? item?.account ?? '',
          channelId: item?.channelId ?? '',
          bufferId: rec.bufferId ?? null,
          mode: rec.mode,
          status: rec.status,
          bufferStatus: bufferStatusOf(rec),
          hash: rec.hash,
          dueAt: new Date(rec.dueAt),
          error: rec.status === 'unknown' ? `${UNKNOWN_PREFIX}${rec.error ? ` (${rec.error})` : ''}` : null,
          previous: rec.previous ?? Prisma.DbNull,
          mediaUrls: item ? item.media.map((m) => m.url) : Prisma.DbNull,
          lastCheckedAt: null,
          statusNote: rec.status === 'unknown' ? 'The answer from Buffer was not clear. It may or may not exist there. Look in Buffer, then resolve it here' : null,
        };
        await dbFor(deps, scope).delivery.upsert({ where: { postId_network: { postId, network } }, create: { companyId: scope.companyId, postId, network, ...data }, update: data });
        written.set(key, sig);
      }
    }
  }

  const save = (): void => {
    chain = chain.then(writeChanged).catch((e) => {
      failure ??= e;
    });
  };
  const flush = async (): Promise<void> => {
    await chain;
    if (failure) throw failure;
  };
  return {
    save,
    flush,
    async saveNow(): Promise<void> {
      save();
      await flush();
    },
  };
}
