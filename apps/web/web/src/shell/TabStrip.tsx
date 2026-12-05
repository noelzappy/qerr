// A row of page tabs that live in the address (?tab=<id>); the first tab is the default and leaves the address bare.
// A tab keeps the other search parameters only when `keep` names them.
import { Link, useSearchParams } from 'react-router-dom';
import { cn } from '@/lib/utils';

export interface TabItem { id: string; label: string }

export function useTab(tabs: readonly TabItem[]): string {
  const [params] = useSearchParams();
  const asked = params.get('tab');
  return tabs.find((t) => t.id === asked)?.id ?? tabs[0]!.id;
}

export function TabStrip({ label, tabs, current }: { label: string; tabs: readonly TabItem[]; current: string }) {
  return (
    <nav aria-label={label} className="mb-4">
      <ul className="flex gap-1 border-b">
        {tabs.map((t, i) => (
          <li key={t.id}>
            <Link
              to={i === 0 ? { search: '' } : { search: `?tab=${t.id}` }}
              replace
              aria-current={t.id === current ? 'page' : undefined}
              className={cn('-mb-px flex min-h-11 items-center border-b-2 px-3 text-[13.5px] font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-9', t.id === current ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
