// Templates: the looks that draw the company's posts. "In use" (templates/InUse.tsx) is the look in use with its designs and their rules;
// "Library" (templates/PackLibrary.tsx) is the template packs and the company's imported looks. Every role reads both; owners and admins
// also change them (the server refuses editors) and get the Advanced link to the look editor (/templates/advanced).
import { Link } from 'react-router-dom';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/kit';
import { useDocumentTitle } from '../hooks';
import { isCompanyAdmin } from '../lib/company';
import { useSession } from '../session';
import { ADVANCED_PATH } from '../shell/nav';
import { TabStrip, useTab } from '../shell/TabStrip';
import { InUse } from './templates/InUse';
import { PackLibrary } from './templates/PackLibrary';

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
  const isAdmin = isCompanyAdmin(me?.role);
  return (
    <>
      <PageHeader title="Templates" actions={<AdvancedLink isAdmin={isAdmin} />} />
      <TabStrip label="Templates" tabs={TABS} current={tab} />
      {tab === 'library' ? <PackLibrary isAdmin={isAdmin} /> : <InUse isAdmin={isAdmin} />}
    </>
  );
}
