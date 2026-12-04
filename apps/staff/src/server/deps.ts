// What every staff route and test works with. Everything outside the process is injected here.
import type { PrismaClient } from '@prisma/client';
import type { StaffAuth } from './auth.js';
import type { StaffConfig } from './config.js';
import type { Mailer } from './mail.js';
import type { StaffLimits } from './rate-limit.js';

export interface StaffDeps {
  prisma: PrismaClient;
  config: StaffConfig;
  now: () => Date;
  // Approve and decline email the company's owners through it.
  mailer: Mailer;
  // Built by createStaffApp; callers do not pass these.
  auth: StaffAuth;
  limits: StaffLimits;
}

export type StaffAppDeps = Omit<StaffDeps, 'auth' | 'limits'> & Partial<Pick<StaffDeps, 'limits'>>;

// A signed-in member of Qerr staff (a StaffUser). Never a company user.
export interface StaffMember {
  id: string;
  email: string;
  name: string;
}

// Hono context variables set by the middleware.
export type StaffEnv = {
  Variables: {
    staff: StaffMember;
    staffSession: { id: string };
    requestId: string;
    clientIp: string;
  };
};
