// The frame of the pages before sign-in: Qerr's own mark above a card. No company's brand is shown here: signed out, nobody is a
// member of anything, so the page carries only the app's own mark; the title names the app (QERR_APP_NAME).
import type { ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { QerrLogo } from './QerrLogo';

export function AuthLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-frame px-4 py-6" id="main">
      <QerrLogo className="h-9" />
      <Card className="w-full max-w-96 gap-0 py-0 shadow-none">
        <CardContent className="flex flex-col gap-4 p-5">
          <div className="flex flex-col gap-3">
            <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
            {children}
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
