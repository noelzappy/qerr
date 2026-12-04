// Choosing a company from the switcher or the picker: tell the server, forget what the last company's pages cached, reload who
// the person is, and open Home (or the waiting page for a company that is not active).
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { useNavigate } from 'react-router-dom';
import { api, type CompanyInfo } from '../api';
import { useAppInfo } from '../app-info';
import { clearCompanyCaches } from '../lib/company-caches';
import { switchCompany } from '../lib/company';
import { errorMessage } from '../lib/errors';
import { useSession } from '../session';

export function useCompanySwitch() {
  const { refresh } = useSession();
  const app = useAppInfo();
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const choose = useCallback(async (company: CompanyInfo) => {
    setBusyId(company.id);
    setError('');
    try {
      await switchCompany(company, { post: (url, body) => api.post(url, body), clearCaches: clearCompanyCaches, navigate: (to) => navigate(to, { replace: true }), refresh });
      app.reload();
    } catch (e) {
      const message = errorMessage(e, 'That company could not be opened. Try again.');
      setError(message);
      toast.error(message);
    } finally {
      setBusyId(null);
    }
  }, [refresh, app, navigate]);
  return { choose, busyId, error };
}
