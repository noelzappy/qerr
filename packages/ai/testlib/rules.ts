// An open world of usage rules for tests that are not about rules: every vault item of the input has a rule with no window, no limit,
// no network filter and no gap (`{ ...defaultRule(target), minGapDays: 0 }`), every picture may be drawn anywhere, and every design a
// look may have (each kind, variants 0 to 9) is open, so a draft or a rewrite judges these tests' posts exactly as before rules existed.
// `lookIsOwn: true` sends every look these tests draw with through the template rules (all open); `batchId: null` is a rewritten post's.
// The tests of the rules themselves (test-draft-rules.ts) build their worlds by hand.
import { POST_KINDS } from '@qerr/engine/design/tokens';
import { PLACEMENTS, defaultRule } from '../src/rules.ts';

const MEDIA = ['photo', 'screen'];
const open = (target: 'fact' | 'picture' | 'template') => ({ ...defaultRule(target), minGapDays: 0 });

export function openWorld(vault: any[] = []): any {
  const items = Array.isArray(vault) ? vault.filter((i) => i && typeof i.id === 'string') : [];
  return {
    facts: items.filter((i) => !MEDIA.includes(i.kind)).map((i) => ({ id: i.id, title: i.title ?? i.id, tags: i.tags ?? [], rule: open('fact'), mustInclude: [], mustAvoid: [] })),
    pictures: items.filter((i) => MEDIA.includes(i.kind)).map((i) => ({ id: i.id, title: i.title ?? i.id, tags: i.tags ?? [], placements: [...PLACEMENTS], topics: [], rule: open('picture') })),
    templates: POST_KINDS.flatMap((kind) => Array.from({ length: 10 }, (_, variant) => ({ ref: `open-${kind}-${variant}`, name: `${kind} ${variant}`, kind, variant, rule: open('template') }))),
    calendar: [], calendarEntries: [], uses: [], lookIsOwn: true, batchId: null,
  };
}
