// What every staff route and test works with. Everything outside the process is injected here.
import type { PrismaClient } from '@prisma/client';
import type { StaffAuth } from './auth.js';
import type { StaffConfig } from './config.js';
import type { Mailer } from './mail.js';
import type { StaffLimits } from './rate-limit.js';
import type { PackGate, PackGateCache } from './services/pack-publish.js';
import type { Storage } from './storage/types.js';

export interface StaffDeps {
  prisma: PrismaClient;
  config: StaffConfig;
  now: () => Date;
  // Approve and decline email the company's owners through it.
  mailer: Mailer;
  // Pack files and previews (7b): the storage a staff member saved in the Storage page (storage/settings.ts), as the company app reads it.
  storage: Storage;
  // The checks a pack's compositions must pass before it is published (render.ts gatePack: drawn over brands/demo with sample, stress
  // and minimal copy). Tests inject their own.
  packGate?: PackGate;
  // Built by createStaffApp; callers do not pass these.
  auth: StaffAuth;
  limits: StaffLimits;
  // The gate's answers kept for a publish that follows an upload (services/pack-publish.ts).
  packGateCache: PackGateCache;
}

export type StaffAppDeps = Omit<StaffDeps, 'auth' | 'limits' | 'packGateCache'> & Partial<Pick<StaffDeps, 'limits'>>;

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
