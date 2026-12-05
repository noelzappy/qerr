// The rule editor (fact, picture and template pages) keeps a half-edited rule: it registers the unsaved-changes guard with its own
// "edited" flag (the pages' guards see only their own forms), and when the stored rule changes underneath an edited form it keeps
// the edits and says so instead of starting again without a word. Drawn as static markup; the decision itself is a pure helper.
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const guard = vi.hoisted(() => ({ calls: [] as boolean[] }));
vi.mock('../web/src/hooks/use-unsaved-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../web/src/hooks/use-unsaved-guard')>()),
  useUnsavedGuard: (dirty: boolean) => { guard.calls.push(dirty); },
}));

const { RuleEditor } = await import('../web/src/pages/library/RuleEditor');
const { toForm, whenStoredChanges } = await import('../web/src/pages/library/rule-form');

const rule = { when: 'always' as const, windowFrom: null, windowUntil: null, calendarEntryIds: [], occasionKinds: [], maxUses: 1, minGapDays: 30, maxPerBatch: null, networks: [] };
afterEach(() => { guard.calls = []; });

describe('the rule editor and unsaved changes', () => {
  it('registers the unsaved-changes guard, never for a person who may not edit, and not while the form is unchanged', () => {
    renderToString(<MemoryRouter><RuleEditor target="fact" rule={rule} canEdit onSave={async () => {}} entries={[]} /></MemoryRouter>);
    expect(guard.calls).toEqual([false]);
    guard.calls = [];
    renderToString(<MemoryRouter><RuleEditor target="template" rule={rule} canEdit={false} onSave={async () => {}} entries={[]} /></MemoryRouter>);
    expect(guard.calls).toEqual([false]);
  });

  it('keeps edits when the stored rule changes underneath them, and starts again otherwise', () => {
    const before = toForm(rule, 'fact');
    const after = toForm({ ...rule, maxUses: 3 }, 'fact');
    const edited = { ...before, minGapDays: '7' };
    expect(whenStoredChanges(edited, before, after, false)).toBe('keep');
    // nothing edited, the edits already match the new copy, or the new copy is the answer to this form's own save
    expect(whenStoredChanges(before, before, after, false)).toBe('reset');
    expect(whenStoredChanges(after, before, after, false)).toBe('reset');
    expect(whenStoredChanges(edited, before, after, true)).toBe('reset');
  });
});
