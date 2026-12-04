// After signing in with several companies and none chosen: pick the one to work in, or create another.
import { Navigate, useNavigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingBlock, Notice } from '@/components/kit';
import { useDocumentTitle } from '../hooks';
import { CREATE_COMPANY_PATH, HOME_PATH, landingFor, PICK_COMPANY_PATH, ROLE_LABEL, STATUS_LABEL } from '../lib/company';
import { useSession } from '../session';
import { AuthLayout } from '../shell/AuthLayout';
import { useCompanySwitch } from '../shell/useCompanySwitch';

export function PickCompany() {
  useDocumentTitle('Choose a company');
  const { me, loading } = useSession();
  const { choose, busyId, error } = useCompanySwitch();
  const navigate = useNavigate();
  if (loading) return <div className="flex min-h-dvh items-center justify-center"><LoadingBlock /></div>;
  if (!me) return <Navigate to="/login" replace />;
  // Nothing to pick (none, or the company is already chosen): go where the person belongs.
  const landing = landingFor(me);
  if (landing.kind === 'stay') return <Navigate to={HOME_PATH} replace />;
  if (landing.kind === 'go' && landing.to !== PICK_COMPANY_PATH) return <Navigate to={landing.to} replace />;
  return (
    <AuthLayout title="Choose a company">
      <p className="text-[13px] text-muted-foreground">You belong to more than one company. Pick the one to work in. You can switch later from the top of the menu.</p>
      {error && <Notice tone="warn">{error}</Notice>}
      <ul className="flex flex-col gap-2">
        {me.companies.map((c) => (
          <li key={c.id}>
            <Button variant="outline" className="h-auto w-full flex-col items-start gap-0.5 px-3 py-2 text-left" disabled={busyId !== null} onClick={() => void choose(c)}>
              <span className="text-[14px] font-medium">{c.name}</span>
              <span className="text-[12px] font-normal text-muted-foreground">{ROLE_LABEL[c.role]} · {STATUS_LABEL[c.status]}</span>
            </Button>
          </li>
        ))}
      </ul>
      <Button variant="ghost" onClick={() => navigate(CREATE_COMPANY_PATH)}><Plus aria-hidden="true" /> Create a company</Button>
    </AuthLayout>
  );
}
