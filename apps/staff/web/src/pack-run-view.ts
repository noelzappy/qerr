// What the Template packs page says about a pack run in progress (kept apart from the page so it can be tested without a browser).
import type { PackRun } from './api.js';

export function runProgressText(run: Pick<PackRun, 'kind' | 'status' | 'progress'>): string {
  if (run.status === 'queued') return 'Waiting for the check before it to finish…';
  const { looksDone, looksTotal, currentLook } = run.progress;
  if (run.status === 'running') {
    if (!currentLook) return run.kind === 'check' ? 'Starting the check…' : 'Starting the publish…';
    return `Checking look ${Math.min(looksDone + 1, looksTotal)} of ${looksTotal}: ${currentLook}`;
  }
  return run.status === 'done' ? 'Done' : 'Failed';
}
