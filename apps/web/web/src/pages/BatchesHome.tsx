// Batches: tabs over the batch board (Batches) and the posting schedule (Publish). /batches?tab=publish is the schedule.
import { Batches } from './Batches';
import { Publish } from './Publish';
import { TabStrip, useTab } from '../shell/TabStrip';

const TABS = [{ id: 'batches', label: 'Batches' }, { id: 'publish', label: 'Publish' }] as const;

export function BatchesHome() {
  const tab = useTab(TABS);
  return (
    <>
      <TabStrip label="Batches" tabs={TABS} current={tab} />
      {tab === 'publish' ? <Publish /> : <Batches />}
    </>
  );
}
