// "When to use this template": the design's usage rule, under the editor. Owners and admins change it (the route is theirs);
// everyone else reads it. It saves on its own, apart from the design's draft: a rule is not part of what is drawn, so saving it
// does not publish the design, and posts already approved are not changed (the next check judges them).
import { useSession } from '../../../session';
import { isCompanyAdmin } from '../../../lib/company';
import { RuleEditor } from '../../library/RuleEditor';
import { lookApi } from './looks-api';
import type { Composition, OwnDetail } from './look-types';

export function TemplateRule({ look, design, onLook }: { look: OwnDetail; design: Composition; onLook: (l: OwnDetail) => void }) {
  const { me } = useSession();
  return (
    <div className="rounded-md border p-4">
      <RuleEditor
        target="template" title="When to use this template" rule={design.rule ?? null} canEdit={isCompanyAdmin(me?.role)}
        onSave={async (body) => { onLook(await lookApi.setRule(look.slug, design.id, body)); }}
      />
    </div>
  );
}
