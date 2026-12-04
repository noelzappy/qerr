// The company the person is working in, with a menu of every company they belong to (role and status) and a way to create one.
import { Check, ChevronsUpDown, Plus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { CREATE_COMPANY_PATH, ROLE_LABEL, STATUS_LABEL } from '../lib/company';
import { useSession } from '../session';
import { useCompanySwitch } from './useCompanySwitch';

export function CompanySwitcher() {
  const { me } = useSession();
  const { choose, error } = useCompanySwitch();
  const navigate = useNavigate();
  if (!me?.active) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" aria-label={`Company: ${me.active.name}. Switch company`} className="h-9 w-full justify-start gap-2 px-2.5 text-[13px] font-medium">
          <span className="min-w-0 flex-1 truncate text-left">{me.active.name}</span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="text-[12px] font-normal text-muted-foreground">Your companies</DropdownMenuLabel>
        {me.companies.map((c) => (
          <DropdownMenuItem key={c.id} onSelect={() => { if (c.id !== me.active?.id) void choose(c); }} className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{c.name}</span>
              <span className="block text-[12px] text-muted-foreground">{ROLE_LABEL[c.role]}{c.status !== 'active' ? ` · ${STATUS_LABEL[c.status]}` : ''}</span>
            </span>
            {c.id === me.active?.id && <Check className="mt-0.5 size-4" aria-label="Current company" />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate(CREATE_COMPANY_PATH)}><Plus aria-hidden="true" /> Create a company</DropdownMenuItem>
        {error && <p role="alert" className="px-2 py-1.5 text-[12px] text-destructive">{error}</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
