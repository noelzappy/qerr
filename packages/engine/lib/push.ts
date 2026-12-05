// Duplicate protection, the push loop and status reconciliation.
// The state is { batch, posts: { [postId]: { [network]: record } } }: what was sent, one record per post and channel. The web
// app builds it from its deliveries table and saves every change back (saveState is called after each Buffer answer).
import { table } from './core.ts';
import { BufferError, probeMedia } from './client.ts';
import { buildRequest } from './batch.ts';

export const getRecord = (state, item) => state.posts[item.postId]?.[item.network];

// The error of the record written just before a create is sent. It stays only when no answer was ever stored.
export const IN_FLIGHT = 'the send stopped before Buffer answered (the process ended or the answer was lost)';

function setRecord(state, item, rec) {
  (state.posts[item.postId] ??= {})[item.network] = rec;
}

// Decide what push does with one item, from its record alone. Nothing is ever sent twice on its own: an unclear earlier
// attempt, a changed route and changed content are refused until a person has looked in Buffer and deleted or resolved
// the old post.
export function decide(rec, item, { live }) {
  if (!rec) return { action: 'create' };
  if (rec.status === 'unknown') return { action: 'refuse', reason: 'an earlier attempt got no clear answer; refresh the status to see whether Buffer has it' };
  // A record made in one Buffer account is not a record in another: a changed route must be handled by a person.
  if (rec.account && item.account && rec.account !== item.account) {
    return { action: 'refuse', reason: `${rec.bufferId} was created in account "${rec.account}" but ${item.network} is now routed to "${item.account}"; delete it from Buffer before sending it again` };
  }
  if (rec.hash === item.hash) {
    if (rec.mode === 'live') return { action: 'skip', reason: `already scheduled (${rec.bufferId})` };
    if (!live) return { action: 'skip', reason: `already a draft (${rec.bufferId})` };
    return { action: 'create', promote: true, note: `draft ${rec.bufferId} stays in Buffer; delete it there` };
  }
  return { action: 'refuse', reason: `content changed since ${rec.bufferId} was created (${rec.mode}); delete it from Buffer before sending it again` };
}

export function planRows(items, state, opts) {
  return items.map((item) => {
    const d = decide(getRecord(state, item), item, opts);
    return { item, ...d };
  });
}

// One Buffer client per account (`clients`, by account name). Stops at the first unexpected error and says which account
// and channel it was, and what was left undone. saveState() may return a promise; it is awaited after every record change,
// including the in-flight record written before each create.
export async function runPush({ rows, clients, state, saveState, live, fetchImpl, log, now = Date.now }) {
  const summary = { created: 0, skipped: 0, refused: 0, failed: 0, unknown: 0, stopped: null, byAccount: {} as Record<string, any>, notAttempted: [] };
  const mode = live ? 'live' : 'draft';
  const count = (item, key) => {
    summary[key]++;
    const a = (summary.byAccount[item.account ?? '-'] ??= { created: 0, skipped: 0, refused: 0, failed: 0, unknown: 0, notAttempted: 0 });
    a[key]++;
  };
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const { item } = row;
    const label = `${item.postId} / ${item.network}`;
    const where = `account "${item.account}", channel ${item.channelId}`;
    const stop = (message) => {
      summary.stopped = message;
      for (const later of rows.slice(index + 1)) {
        if (later.action !== 'create') continue;
        summary.byAccount[later.item.account ?? '-'] ??= { created: 0, skipped: 0, refused: 0, failed: 0, unknown: 0, notAttempted: 0 };
        summary.byAccount[later.item.account ?? '-'].notAttempted++;
        summary.notAttempted.push({ postId: later.item.postId, network: later.item.network, account: later.item.account });
        log(`NOT SENT ${later.item.postId} / ${later.item.network} (account "${later.item.account}"): the run stopped before it`);
      }
    };
    if (row.action === 'skip') { count(item, 'skipped'); log(`skip    ${label}: ${row.reason}`); continue; }
    if (row.action === 'refuse') { count(item, 'refused'); log(`REFUSE  ${label}: ${row.reason}`); continue; }
    if (!item.account) { count(item, 'refused'); log(`REFUSE  ${label}: ${item.network} has no route to a Buffer account`); continue; }
    if (!item.channelId) { count(item, 'refused'); log(`REFUSE  ${label}: no channel id for ${item.network}`); continue; }
    const api = clients[item.account];
    if (!api) { count(item, 'refused'); log(`REFUSE  ${label}: no Buffer client for account "${item.account}"`); continue; }
    if (live && Date.parse(item.dueAt) <= now()) { count(item, 'refused'); log(`REFUSE  ${label}: dueAt ${item.dueAt} is in the past`); continue; }

    const missing = item.media.filter((m) => !m.url).map((m) => m.rel);
    if (missing.length) { count(item, 'refused'); log(`REFUSE  ${label}: media not uploaded: ${missing.join(', ')}`); continue; }
    const bad = [];
    for (const m of item.media) {
      const probe = await probeMedia(m.url, fetchImpl);
      if (!probe.ok) bad.push(`${m.url} -> ${probe.reason}`);
    }
    if (bad.length) { count(item, 'refused'); log(`REFUSE  ${label}: media not reachable:\n          ${bad.join('\n          ')}`); continue; }

    const { query, variables } = buildRequest(item, { draft: !live });
    const previous = getRecord(state, item);
    const base = { account: item.account, channelId: item.channelId, mode, dueAt: item.dueAt, hash: item.hash, at: new Date(now()).toISOString() };
    const history = previous?.bufferId ? [...(previous.previous ?? []), { bufferId: previous.bufferId, mode: previous.mode, hash: previous.hash, ...(previous.account ? { account: previous.account } : {}) }] : previous?.previous;
    const withHistory = (rec) => (history ? { ...rec, previous: history } : rec);
    // Before Buffer is asked, the record says "unknown": a run that stops while the create is in flight (the process ends, the
    // answer is lost) leaves a record every later plan refuses until a person has looked in Buffer. saveState is awaited, so the
    // create is never sent before that record is stored; if it cannot be stored, nothing is sent.
    setRecord(state, item, withHistory({ ...base, status: 'unknown', text: item.text, error: IN_FLIGHT }));
    await saveState();
    // Buffer clearly created nothing: the record goes back to what it was (no record, or the draft that was being made live).
    const restore = async () => {
      if (previous) setRecord(state, item, previous);
      else {
        delete state.posts[item.postId][item.network];
        if (!Object.keys(state.posts[item.postId]).length) delete state.posts[item.postId];
      }
      await saveState();
    };
    try {
      const data = await api.gql(query, variables);
      const res = data?.createPost;
      if (res?.post?.id) {
        setRecord(state, item, withHistory({ ...base, status: 'created', bufferId: res.post.id }));
        await saveState();
        count(item, 'created');
        log(`created ${label}: ${mode} ${res.post.id} for ${item.dueAt} (account "${item.account}")`);
      } else if (res && typeof res.message === 'string') {
        await restore();
        count(item, 'failed');
        stop(`Buffer refused ${label} (${where}): ${res.message}`);
        break;
      } else {
        throw new BufferError(`createPost returned an unrecognised answer (${res?.__typename ?? 'nothing'})`, { kind: 'parse', ambiguous: true });
      }
    } catch (e) {
      // Anything else (a bug, a state that could not be saved) leaves the in-flight record as it is: unknown.
      if (!(e instanceof BufferError)) throw e;
      if (e.ambiguous) {
        setRecord(state, item, withHistory({ ...base, status: 'unknown', text: item.text, error: e.message }));
        await saveState();
        count(item, 'unknown');
        stop(`No clear answer for ${label} (${where}): ${e.message}. It may or may not exist in Buffer. NOT retried. Refresh the status and look in Buffer before anything else.`);
      } else {
        await restore();
        count(item, 'failed');
        stop(`Stopped at ${label} (${where}): ${e.message}`);
      }
      break;
    }
  }
  return summary;
}

export async function resolveOrg(client, configuredId) {
  if (configuredId) return configuredId;
  const data = await client.gql('query { account { organizations { id name } } }');
  const orgs = data?.account?.organizations ?? [];
  if (orgs.length === 1) return orgs[0].id;
  throw new Error(orgs.length ? `Several organizations found; set the account's organization id to one of: ${orgs.map((o) => `${o.id} (${o.name})`).join(', ')}` : 'No organizations found for this key.');
}

// withChannel: whether the listing asks for each post's channelId (unconfirmed against real Buffer; see docs/buffer-api-notes.md).
const postsQuery = (orgId, status, withChannel = true) => `query { posts(input: { organizationId: ${JSON.stringify(orgId)}, sort: [{ field: dueAt, direction: asc }], filter: { status: [${status}] } }) { edges { node { id text dueAt${withChannel ? ' channelId' : ''} } } } }`;
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// Lists what Buffer holds, per account, and reconciles it with the state. Unknown records are resolved only on an
// unambiguous match inside the account they belong to, on the channel they were sent to, of the kind they were sent as, never to
// a post the record already names and never to one another record (or the caller's heldIds) holds. accounts: [{ name, client,
// orgId }]; accountOf(network) names the account for a record that carries no `account`. A record or a listed post without a
// channel id is never guessed.
export async function runStatus({ accounts, accountOf = (_network?: string) => null, state, saveState, log, heldIds = new Set<string>() }: { accounts: any[]; accountOf?: (network?: string) => string | null; state: any; saveState: () => unknown; log: (line: string) => void; heldIds?: Set<string> }) {
  const list = accounts;
  const remote = new Map();
  const failed = new Set();
  for (const acc of list) {
    const found = [];
    remote.set(acc.name, found);
    for (const status of ['scheduled', 'draft']) {
      try {
        let data;
        try {
          data = await acc.client.gql(postsQuery(acc.orgId, status));
        } catch (e) {
          // A GraphQL error (Buffer answered, and refused the query) may mean the channelId field does not exist: list once more
          // without it, so posts known by id are still checked. Posts listed that way carry no channel, so no unknown record is
          // ever guessed from them. Any other error is a listing failure, as before.
          if (!(e instanceof BufferError) || e.kind !== 'graphql') throw e;
          log(`Buffer refused the "${status}" listing with channel ids for account "${acc.name}" (${e.message}); listed without them, so unknown records are not matched by text and time`);
          data = await acc.client.gql(postsQuery(acc.orgId, status, false));
        }
        for (const e of data?.posts?.edges ?? []) found.push({ ...e.node, listedAs: status });
      } catch (e) {
        failed.add(acc.name);
        log(`Could not list "${status}" posts for account "${acc.name}": ${e.message}${status === 'draft' ? '\n  (the draft status enum value is unverified against real Buffer)' : ''}`);
      }
    }
    log(`\nBuffer account "${acc.name}" holds ${found.length} scheduled/draft posts (first page only):`);
    log(table(['listed as', 'id', 'due (UTC)', 'text'], found.map((p) => [p.listedAs, p.id, p.dueAt ?? '-', norm(p.text).slice(0, 50)])));
  }

  const rows = [];
  let changed = false;
  // Every Buffer id a record already holds: a guess never takes one, so two rows can never stand for one Buffer post.
  const held = new Set<string>(heldIds);
  for (const byNetwork of Object.values(state.posts) as any[]) {
    for (const rec of Object.values(byNetwork) as any[]) {
      if (rec.bufferId) held.add(rec.bufferId);
      for (const p of rec.previous ?? []) if (p.bufferId) held.add(p.bufferId);
    }
  }
  for (const [postId, byNetwork] of Object.entries(state.posts)) {
    for (const [network, rec] of Object.entries(byNetwork)) {
      const name = rec.account ?? accountOf(network);
      const mine = remote.get(name);
      let hit = mine?.find((p) => p.id === rec.bufferId);
      if (!hit && rec.status === 'unknown' && mine) {
        // A guess must be listed as the kind the record was sent as (live: scheduled, draft: draft), and is never a post the record
        // already knew: the draft an interrupted promote was made from has the same text and time, and must not stand for the live post.
        const known = new Set([rec.bufferId, ...(rec.previous ?? []).map((p) => p.bufferId)].filter(Boolean));
        const kind = rec.mode === 'live' ? 'scheduled' : 'draft';
        // It must also be on the record's own channel (two networks of one account can carry the same text and time), and never
        // a post another record holds.
        const guesses = mine.filter((p) => p.listedAs === kind && !known.has(p.id) && !held.has(p.id) && rec.channelId && p.channelId === rec.channelId
          && p.dueAt === rec.dueAt && rec.text && norm(p.text) === norm(rec.text));
        if (guesses.length === 1) {
          hit = guesses[0];
          Object.assign(rec, { status: 'created', bufferId: hit.id, resolvedBy: 'status', account: name });
          delete rec.error;
          held.add(hit.id);
          changed = true;
        }
      }
      const verdict = !mine ? `account "${name}" is not set up`
        : hit ? `in Buffer (${hit.listedAs})`
          : failed.has(name) ? `could not list account "${name}"; check Buffer by hand`
            : rec.status === 'unknown' ? 'UNKNOWN: not found; check Buffer by hand'
              : 'not in the scheduled/draft lists (published, deleted, or on a later page)';
      rows.push([postId, network, name, rec.mode, rec.bufferId ?? '-', verdict]);
    }
  }
  if (changed) saveState();
  log(`\nLocal state (${rows.length} records):`);
  log(rows.length ? table(['post', 'channel', 'account', 'mode', 'buffer id', 'in Buffer?'], rows) : '(nothing pushed yet)');
  return { remote: [...remote.values()].flat(), rows };
}
