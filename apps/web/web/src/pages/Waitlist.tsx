// The waiting page: the session's company is not active (waiting for approval, declined or disabled). It shows where the
// company stands and what happens next, and offers only switching company, creating one and signing out: no settings, keys or
// navigation, which the server refuses for such a company anyway.
import { useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ArrowRight, LogOut, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingBlock, Notice } from '@/components/kit';
import { api, type CompanyInfo } from '../api';
import { useAppInfo } from '../app-info';
import { activeElsewhere, CREATE_COMPANY_PATH, HOME_PATH, landingFor, STATUS_LABEL } from '../lib/company';
import { errorMessage } from '../lib/errors';
import { useDocumentTitle } from '../hooks';
import { useSession } from '../session';
import { AuthLayout } from '../shell/AuthLayout';
import { CompanySwitcher } from '../shell/CompanySwitcher';
import { useCompanySwitch } from '../shell/useCompanySwitch';

function nextSteps(status: CompanyInfo['status'], appName: string): string[] {
  if (status === 'waiting') {
    return [
      `The ${appName} team looks at each new company before it can start. We will email you when it is approved.`,
      'Until then nothing can be set up or posted for it. You can come back here at any time to check.',
    ];
  }
  if (status === 'declined') return [`${appName} could not open an account for this company. If you think that is a mistake, reply to the email we sent you.`];
  return [`This company has been turned off by the ${appName} team. Nothing can be made or sent for it until it is turned on again. Reply to our email if you need to know more.`];
}

export function Waitlist() {
  const { appName } = useAppInfo();
  useDocumentTitle('Waiting for approval');
  const { me, loading, refresh, signOut } = useSession();
  const navigate = useNavigate();
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState('');
  const { choose, busyId } = useCompanySwitch();

  if (loading) return <div className="flex min-h-dvh items-center justify-center"><LoadingBlock /></div>;
  if (!me) return <Navigate to="/login" replace />;
  if (!me.active) {
    const landing = landingFor(me);
    return <Navigate to={landing.kind === 'go' ? landing.to : HOME_PATH} replace />;
  }
  if (me.active.status === 'active') return <Navigate to={HOME_PATH} replace />;
  const company = me.active;

  async function check() {
    setChecking(true);
    setMessage('');
    try {
      const { status } = await api.get<{ status: CompanyInfo['status'] }>('/api/waitlist');
      if (status === company.status) setMessage(`Still ${STATUS_LABEL[status].toLowerCase()}.`);
      await refresh();
    } catch (err) {
      setMessage(errorMessage(err));
    } finally {
      setChecking(false);
    }
  }

  return (
    <AuthLayout title={company.status === 'waiting' ? 'You\'re on the waitlist' : STATUS_LABEL[company.status]}>
      <CompanySwitcher />
      <p className="text-[14px]"><span className="font-medium">{company.name}</span> · {STATUS_LABEL[company.status]}</p>
      {nextSteps(company.status, appName).map((p) => <p key={p} className="text-[13px] text-muted-foreground">{p}</p>)}
      {message && <Notice tone="warn">{message}</Notice>}
      {activeElsewhere(me).length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-[13px] font-medium">Ready to use</p>
          {activeElsewhere(me).map((c) => (
            <Button key={c.id} disabled={busyId !== null} onClick={() => void choose(c)}>Open {c.name} <ArrowRight aria-hidden="true" /></Button>
          ))}
        </div>
      )}
      <div className="flex flex-col gap-2">
        {company.status === 'waiting' && <Button variant="outline" disabled={checking} onClick={() => void check()}><RefreshCw aria-hidden="true" /> Check again</Button>}
        <Button variant="ghost" onClick={() => navigate(CREATE_COMPANY_PATH)}><Plus aria-hidden="true" /> Create another company</Button>
        <Button variant="ghost" onClick={() => { void signOut().then(() => navigate('/login', { replace: true })); }}><LogOut aria-hidden="true" /> Sign out</Button>
      </div>
    </AuthLayout>
  );
}
