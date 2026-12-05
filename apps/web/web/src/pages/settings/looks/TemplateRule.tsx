// "When to use this template": the design's usage rule, under the editor. Owners and admins change it (the route is theirs);
// everyone else reads it. It saves on its own, apart from the design's draft: a rule is not part of what is drawn, so saving it
// does not publish the design, and posts already approved are not changed (the next check judges them).
import { useSession } from '../../../session';
import { isCompanyAdmin } from '../../../lib/company';
import { RuleEditor } from '../../library/RuleEditor';
import { lookApi } from './looks-api';
import type { Composition, OwnDetail } from './look-types';

// `look` and `design` need only the look's slug and the design's id and rule: the design editor passes its whole look, the Templates page's
// "In use" tab the slim view of GET /api/looks/in-use.
export function TemplateRule({ look, design, onLook, title = 'When to use this template' }: {
  look: Pick<OwnDetail, 'slug'>; design: Pick<Composition, 'id' | 'rule'>; onLook: (l: OwnDetail) => void; title?: string;
}) {
  const { me } = useSession();
  return (
    <div className="rounded-md border p-4">
      <RuleEditor
        target="template" title={title} rule={design.rule ?? null} canEdit={isCompanyAdmin(me?.role)}
        onSave={async (body) => { onLook(await lookApi.setRule(look.slug, design.id, body)); }}
      />
    </div>
  );
}
