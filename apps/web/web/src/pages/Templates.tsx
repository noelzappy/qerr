// Templates: the looks that draw the company's posts. "In use" and "Library" are filled by the library task; owners and
// admins also get the Advanced link to the look editor (/templates/advanced).
import { Link } from 'react-router-dom';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmptyBlock, PageHeader } from '@/components/kit';
import { useDocumentTitle } from '../hooks';
import { isCompanyAdmin } from '../lib/company';
import { useSession } from '../session';
import { ADVANCED_PATH } from '../shell/nav';
import { TabStrip, useTab } from '../shell/TabStrip';

const TABS = [{ id: 'in-use', label: 'In use' }, { id: 'library', label: 'Library' }] as const;

// The way into the look editor; nothing at all for an editor.
export function AdvancedLink({ isAdmin }: { isAdmin: boolean }) {
  if (!isAdmin) return null;
  return <Button asChild variant="outline"><Link to={ADVANCED_PATH}><SlidersHorizontal aria-hidden="true" />Advanced</Link></Button>;
}

export function Templates() {
  useDocumentTitle('Templates');
  const { me } = useSession();
  const tab = useTab(TABS);
  return (
    <>
      <PageHeader title="Templates" actions={<AdvancedLink isAdmin={isCompanyAdmin(me?.role)} />} />
      <TabStrip label="Templates" tabs={TABS} current={tab} />
      {tab === 'library'
        ? <EmptyBlock title="The template library is coming">Ready-made templates will be listed here.</EmptyBlock>
        : <EmptyBlock title="Nothing to show here yet">The templates your posts use will be listed here.</EmptyBlock>}
    </>
  );
}
