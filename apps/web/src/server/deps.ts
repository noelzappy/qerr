// The shape every route, job and test works with. Everything outside the process is injected here.
import type { PrismaClient } from '@prisma/client';
import type { AppAuth } from './auth.js';
import type { AppConfig } from './config.js';
import type { Jobs } from './jobs/types.js';
import type { Mailer } from './mail.js';
import type { Limits } from './rate-limit.js';
import type { Storage } from './storage/types.js';

// A person's role in one company (Membership.role). There is no global role.
export type Role = 'owner' | 'admin' | 'editor';
export type CompanyStatus = 'waiting' | 'active' | 'declined' | 'disabled';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}

// The signed-in person in the session's active company, resolved from their membership by requireMember.
export interface Member {
  userId: string;
  companyId: string;
  role: Role;
  status: CompanyStatus;
}

export interface Deps {
  prisma: PrismaClient;
  config: AppConfig;
  // Every outbound HTTP call (Buffer, AI, search) goes through this, so tests can fake the other side.
  fetchImpl: typeof fetch;
  storage: Storage;
  jobs: Jobs;
  mailer: Mailer;
  now: () => Date;
  // Built by buildDeps; callers of createAppAndDeps do not pass these.
  auth: AppAuth;
  limits: Limits;
}

export type AppDeps = Omit<Deps, 'auth' | 'limits'> & Partial<Pick<Deps, 'limits'>>;

// Hono context variables set by the middleware.
// `session` and `user` are set by requireUser; `member` by requireMember, only when the session's active company is one the user
// belongs to.
export type AppEnv = {
  Variables: {
    user: SessionUser;
    session: { id: string; activeCompanyId: string | null };
    member: Member;
    requestId: string;
    clientIp: string;
  };
};
