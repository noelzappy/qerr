// Library: tabs over the pictures (Library) and the facts the AI may use (Vault). /library?tab=facts is the facts list.
import { Library } from './Library';
import { Vault } from './Vault';
import { TabStrip, useTab } from '../shell/TabStrip';

const TABS = [{ id: 'pictures', label: 'Pictures' }, { id: 'facts', label: 'Facts' }] as const;

export function LibraryHome() {
  const tab = useTab(TABS);
  return (
    <>
      <TabStrip label="Library" tabs={TABS} current={tab} />
      {tab === 'facts' ? <Vault /> : <Library />}
    </>
  );
}
