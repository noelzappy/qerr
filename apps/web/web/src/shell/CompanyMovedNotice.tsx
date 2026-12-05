// Shown over every page once another tab has moved the shared session to another company (or signed in as someone else). This
// tab still shows the old company, and the server refuses its requests (409 companyChanged), so nothing here is read from or
// written into the wrong company. The page stays as it is, so the person can copy anything unsaved before they reload.
import { RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Notice } from '@/components/kit/notice';
import { useSession } from '../session';

export function CompanyMovedNotice() {
  const { companyMoved, me } = useSession();
  if (!companyMoved) return null;
  return (
    <div className="fixed inset-x-0 top-3 z-[60] mx-auto w-[min(40rem,calc(100%-1.5rem))] rounded-lg bg-background shadow-lg">
      <Notice
        tone="bad"
        title="This tab is out of date."
        actions={<Button size="sm" onClick={() => window.location.reload()}><RotateCw aria-hidden="true" />Reload</Button>}
      >
        In another tab you switched company or signed in as someone else. This tab still shows{' '}
        {me?.active?.name ?? 'the company you had open'}, so nothing here can be saved. Copy anything you have not saved, then reload.
      </Notice>
    </div>
  );
}
