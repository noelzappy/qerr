// The AI's own image of a post: whether it is in use, why it is not, and what a person can do about it. The page the AI wrote is never sent
// here, only its state (services/ai-page-model.ts on the server); the image itself is the post's saved picture.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { api } from '../../api';
import { errorMessage } from '../../lib/errors';
import { BusyButton, Notice } from '@/components/kit';
import { useActivityRun } from '@/hooks/use-activity';
import { isActive, progressText } from '@/lib/activity';
import type { AiPageView, DesignBlock, MediaView, PostDetail, PostView } from './types';

const SAYS: Record<AiPageView['state'], string> = {
  on: 'In use. The AI made this whole image for the post\'s words and picture, and it passed every check.',
  off: 'Kept, but the look\'s design is in use.',
  stale: 'The AI image was made for other words or another picture, so the look\'s design is in use.',
  failed: 'The AI made no image that passed the checks, so the look\'s design is in use.',
  refused: 'The AI image no longer passes the checks, so the look\'s design was used.',
};

export function AiImage({ post, dirty, onChanged }: { post: PostView; dirty: boolean; onChanged: (next?: PostDetail) => void }) {
  const [busy, setBusy] = useState<'switch' | 'make' | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const { run } = useActivityRun(runId);
  const making = !!runId && (!run || isActive(run));
  const status = run?.status;
  useEffect(() => {
    if (!status || status === 'queued' || status === 'running') return;
    setRunId(null);
    if (status === 'failed') toast.error(run?.error ?? 'The AI image could not be made');
    onChanged();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);
  if (post.design?.template !== 'post') return null;
  const page = post.aiPage ?? null, state = page?.state;

  async function act(what: 'switch' | 'make') {
    setBusy(what);
    try {
      if (what === 'switch') onChanged(await api.post<PostDetail>(`/api/posts/${encodeURIComponent(post.id)}/page/switch`, { on: state === 'off' }));
      else {
        const r = await api.post<{ alreadyQueued: boolean; activityId: string | null }>(`/api/batches/${encodeURIComponent(post.batchId)}/pages`, { postIds: [post.id] });
        if (r.activityId) setRunId(r.activityId);
        toast.success(r.alreadyQueued ? 'An AI image of this post is already on its way' : 'The AI is making the image. This takes a few minutes; you can leave this page');
      }
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }
  const blocked = dirty || !!busy || making, title = dirty ? 'Save your changes first' : undefined;
  const make = state === 'on' || state === 'off' ? 'Make another' : state === 'stale' ? 'Make a new one' : state ? 'Try again' : 'Make an AI image';
  return (
    <section aria-label="AI image" className="flex flex-col gap-2 border-t pt-4">
      <h3 className="text-[13.5px] font-semibold">AI image</h3>
      {state === 'failed' || state === 'refused'
        ? <Notice tone="warn">{SAYS[state]}</Notice>
        : <p className="text-[13px] text-muted-foreground">{state ? SAYS[state] : 'The AI can make this post\'s whole image: layout, type and picture. The words stay yours.'}</p>}
      {page?.idea && state !== 'failed' && <p className="text-[13px] [overflow-wrap:anywhere]"><span className="font-medium">The idea:</span> {page.idea}</p>}
      {!!page?.reasons.length && (
        <div className="text-[13px] text-muted-foreground">
          <p>{state === 'on' || state === 'off' ? 'The last try to make another did not pass:' : 'Why:'}</p>
          <ul className="list-disc space-y-1 pl-[18px]">{page.reasons.map((r, i) => <li key={i} className="[overflow-wrap:anywhere]">{r}</li>)}</ul>
        </div>
      )}
      {making && <p role="status" className="text-[13px] text-muted-foreground">{run ? progressText(run.progress, run.status) : 'Waiting for its turn'}</p>}
      <div className="flex flex-wrap gap-2">
        {(state === 'on' || state === 'off' || state === 'refused') && (
          <BusyButton size="sm" variant="outline" loading={busy === 'switch'} disabled={blocked} title={title} onClick={() => void act('switch')}>{state === 'off' ? 'Use the AI image' : 'Use the look\'s design'}</BusyButton>
        )}
        <BusyButton size="sm" variant="outline" loading={busy === 'make' || making} disabled={blocked} title={title} onClick={() => void act('make')}>{make}</BusyButton>
      </div>
    </section>
  );
}

/** The AI image to show as the post's preview: only while it is in use and the design in the form is the saved one (the live preview draws the look's). */
export const aiImageShown = (post: PostView | null, design: DesignBlock | null): MediaView | null =>
  post?.aiPage?.state === 'on' && JSON.stringify(design) === JSON.stringify(post.design) ? post.media.find((m) => m.kind === 'image' && m.source === 'render' && m.url) ?? null : null;

export function AiImageTag({ page }: { page: AiPageView | null | undefined }) {
  if (page?.state !== 'on' && page?.state !== 'failed' && page?.state !== 'refused') return null;
  const on = page.state === 'on';
  return (
    <span className="pointer-events-none absolute left-1 top-1 rounded bg-background/90 px-1 py-px text-[10.5px] leading-4 font-medium text-foreground" title={on ? 'The AI made this image' : SAYS[page.state]}>
      {on ? 'AI image' : 'No AI image'}
    </span>
  );
}
