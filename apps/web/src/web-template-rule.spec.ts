// A template's usage rule saves through the composition's rule route, and the look that comes back is what the editor adopts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../web/src/api';
import { lookApi } from '../web/src/pages/settings/looks/looks-api';

afterEach(() => vi.restoreAllMocks());

describe('saving a template rule', () => {
  it('patches /compositions/:id/rule with the whole rule and returns the look', async () => {
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({ look: { slug: 'mine' } });
    const rule = { when: 'always', maxPerBatch: 2 };
    await expect(lookApi.setRule('mine', 'c1', rule)).resolves.toEqual({ slug: 'mine' });
    expect(patch).toHaveBeenCalledWith('/api/settings/looks/mine/compositions/c1/rule', rule);
  });
});
