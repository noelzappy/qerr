-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL,
    "activeCompanyId" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verifications" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "companies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "website" TEXT,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "platform_storage" (
    "id" TEXT NOT NULL DEFAULT 'platform',
    "driver" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL DEFAULT '',
    "region" TEXT NOT NULL DEFAULT '',
    "bucket" TEXT NOT NULL DEFAULT '',
    "forcePathStyle" BOOLEAN NOT NULL DEFAULT true,
    "publicPrefix" TEXT NOT NULL,
    "publicBaseUrl" TEXT NOT NULL DEFAULT '',
    "accessKeyIdEnc" TEXT,
    "secretAccessKeyEnc" TEXT,
    "keyIdLast4" TEXT,
    "secretLast4" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedByStaffId" TEXT,

    CONSTRAINT "platform_storage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_settings" (
    "companyId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "company_settings_pkey" PRIMARY KEY ("companyId","key")
);

-- CreateTable
CREATE TABLE "invites" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "companyId" TEXT,
    "actorId" TEXT,
    "actorEmail" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT,
    "entityId" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "buffer_accounts" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyCipher" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "keyLast4" TEXT NOT NULL,
    "keyExpiresAt" TIMESTAMP(3),
    "organizationId" TEXT,
    "captionLimits" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "buffer_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "channel_routes" (
    "companyId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "channelName" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_routes_pkey" PRIMARY KEY ("companyId","network")
);

-- CreateTable
CREATE TABLE "ai_providers" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "keyCipher" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "keyLast4" TEXT NOT NULL,
    "tasks" TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "inputPricePerMTok" DOUBLE PRECISION,
    "outputPricePerMTok" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_calls" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL DEFAULT 'llm',
    "task" TEXT,
    "provider" TEXT,
    "model" TEXT,
    "tokensIn" INTEGER,
    "tokensOut" INTEGER,
    "costUsd" DOUBLE PRECISION,
    "durationMs" INTEGER,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "runId" TEXT,
    "batchId" TEXT,
    "actorId" TEXT,

    CONSTRAINT "ai_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_settings" (
    "companyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "keyCipher" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "keyLast4" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_settings_pkey" PRIMARY KEY ("companyId")
);

-- CreateTable
CREATE TABLE "vault_items" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "sourceUrl" TEXT,
    "sourceNotes" TEXT,
    "recordedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'unconfirmed',
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "tags" TEXT[],
    "fileKey" TEXT,
    "fileName" TEXT,
    "contentType" TEXT,
    "size" INTEGER,
    "phoneFramed" BOOLEAN,
    "role" TEXT NOT NULL DEFAULT 'photo',
    "tintable" BOOLEAN NOT NULL DEFAULT false,
    "width" INTEGER,
    "height" INTEGER,
    "licence" TEXT,
    "licenceNotes" TEXT,
    "peoplePresent" BOOLEAN NOT NULL DEFAULT false,
    "consentRecorded" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "presentation" TEXT NOT NULL DEFAULT '',
    "preferredKinds" TEXT[],
    "mustInclude" TEXT[],
    "mustAvoid" TEXT[],
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "placements" TEXT[],
    "topics" TEXT[],

    CONSTRAINT "vault_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batches" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "defaultTime" TEXT NOT NULL,
    "defaultNetworks" TEXT[],
    "periodStart" TEXT,
    "periodEnd" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "aiDraft" JSONB,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "posts" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "postKey" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "time" TEXT NOT NULL,
    "caption" TEXT NOT NULL,
    "networks" JSONB NOT NULL DEFAULT '{}',
    "design" JSONB,
    "designAlt" JSONB,
    "media" JSONB NOT NULL DEFAULT '[]',
    "renderStatus" TEXT NOT NULL DEFAULT 'none',
    "renderError" TEXT,
    "sources" TEXT[],
    "warnings" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'draft',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seriesId" TEXT,
    "seriesNumber" INTEGER,
    "calendarEntryId" TEXT,

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deliveries" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "network" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "bufferId" TEXT,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "bufferStatus" TEXT,
    "hash" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "error" TEXT,
    "previous" JSONB,
    "mediaUrls" JSONB,
    "lastCheckedAt" TIMESTAMP(3),
    "statusNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_runs" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "title" TEXT NOT NULL,
    "actorId" TEXT,
    "batchId" TEXT,
    "postId" TEXT,
    "jobId" TEXT,
    "progress" JSONB,
    "result" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_profiles" (
    "companyId" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "advanced" JSONB NOT NULL DEFAULT '{}',
    "logoFullKey" TEXT,
    "logoFullWidth" INTEGER,
    "logoFullHeight" INTEGER,
    "logoMarkKey" TEXT,
    "fontKey" TEXT,
    "fontFamily" TEXT,
    "assets" JSONB NOT NULL DEFAULT '{}',
    "activeLookRef" TEXT NOT NULL DEFAULT 'shipped:clean',
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brand_profiles_pkey" PRIMARY KEY ("companyId")
);

-- CreateTable
CREATE TABLE "design_references" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "analysis" JSONB,
    "brief" TEXT,
    "error" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "design_references_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_looks" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "origin" TEXT NOT NULL,
    "engineSchema" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "gate" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "packVersionId" TEXT,
    "packLookId" TEXT,
    "importedHash" TEXT,

    CONSTRAINT "brand_looks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_look_compositions" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "lookId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "name" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "draft" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "gate" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brand_look_compositions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_rules" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "vaultItemId" TEXT,
    "compositionId" TEXT,
    "when" TEXT NOT NULL DEFAULT 'always',
    "windowFrom" TEXT,
    "windowUntil" TEXT,
    "calendarEntryIds" TEXT[],
    "occasionKinds" TEXT[],
    "maxUses" INTEGER,
    "minGapDays" INTEGER NOT NULL,
    "maxPerBatch" INTEGER,
    "networks" TEXT[],
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_entries" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "catalogueId" TEXT,
    "country" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "startDate" TEXT,
    "endDate" TEXT,
    "yearly" BOOLEAN NOT NULL DEFAULT false,
    "leadDays" INTEGER NOT NULL DEFAULT 7,
    "note" TEXT NOT NULL DEFAULT '',
    "sourceUrl" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calendar_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_series" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "variants" INTEGER[],
    "lookRef" TEXT,
    "mark" TEXT,
    "markField" TEXT NOT NULL DEFAULT 'label',
    "cadence" TEXT NOT NULL,
    "weekday" INTEGER,
    "firstNumber" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brand_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_users" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "staff_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_sessions" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "token" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL,

    CONSTRAINT "staff_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_accounts" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "refreshTokenExpiresAt" TIMESTAMP(3),
    "scope" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_verifications" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_audit_logs" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "staffId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "companyId" TEXT,
    "detail" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "staff_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "packs" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'hidden',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "packs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pack_versions" (
    "id" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedByStaffId" TEXT,
    "previews" JSONB NOT NULL,

    CONSTRAINT "pack_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pack_files" (
    "id" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "licence" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "credit" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,

    CONSTRAINT "pack_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_key" ON "sessions"("token");

-- CreateIndex
CREATE INDEX "sessions_userId_idx" ON "sessions"("userId");

-- CreateIndex
CREATE INDEX "accounts_userId_idx" ON "accounts"("userId");

-- CreateIndex
CREATE INDEX "verifications_identifier_idx" ON "verifications"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "companies_slug_key" ON "companies"("slug");

-- CreateIndex
CREATE INDEX "memberships_companyId_idx" ON "memberships"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_userId_companyId_key" ON "memberships"("userId", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "invites_tokenHash_key" ON "invites"("tokenHash");

-- CreateIndex
CREATE INDEX "invites_email_idx" ON "invites"("email");

-- CreateIndex
CREATE INDEX "invites_companyId_email_idx" ON "invites"("companyId", "email");

-- CreateIndex
CREATE INDEX "audit_logs_at_idx" ON "audit_logs"("at");

-- CreateIndex
CREATE INDEX "audit_logs_action_idx" ON "audit_logs"("action");

-- CreateIndex
CREATE INDEX "audit_logs_companyId_at_idx" ON "audit_logs"("companyId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "buffer_accounts_id_companyId_key" ON "buffer_accounts"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "buffer_accounts_companyId_name_key" ON "buffer_accounts"("companyId", "name");

-- CreateIndex
CREATE INDEX "channel_routes_accountId_idx" ON "channel_routes"("accountId");

-- CreateIndex
CREATE INDEX "ai_providers_companyId_idx" ON "ai_providers"("companyId");

-- CreateIndex
CREATE INDEX "ai_calls_companyId_at_idx" ON "ai_calls"("companyId", "at");

-- CreateIndex
CREATE INDEX "ai_calls_batchId_idx" ON "ai_calls"("batchId");

-- CreateIndex
CREATE INDEX "vault_items_kind_idx" ON "vault_items"("kind");

-- CreateIndex
CREATE INDEX "vault_items_status_idx" ON "vault_items"("status");

-- CreateIndex
CREATE INDEX "vault_items_companyId_role_idx" ON "vault_items"("companyId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "vault_items_id_companyId_key" ON "vault_items"("id", "companyId");

-- CreateIndex
CREATE INDEX "batches_ownerId_idx" ON "batches"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "batches_id_companyId_key" ON "batches"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "batches_companyId_name_key" ON "batches"("companyId", "name");

-- CreateIndex
CREATE INDEX "posts_batchId_idx" ON "posts"("batchId");

-- CreateIndex
CREATE INDEX "posts_seriesId_idx" ON "posts"("seriesId");

-- CreateIndex
CREATE INDEX "posts_calendarEntryId_idx" ON "posts"("calendarEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "posts_id_companyId_key" ON "posts"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "posts_batchId_postKey_key" ON "posts"("batchId", "postKey");

-- CreateIndex
CREATE INDEX "deliveries_companyId_idx" ON "deliveries"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "deliveries_postId_network_key" ON "deliveries"("postId", "network");

-- CreateIndex
CREATE INDEX "activity_runs_status_idx" ON "activity_runs"("status");

-- CreateIndex
CREATE INDEX "activity_runs_companyId_createdAt_idx" ON "activity_runs"("companyId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "activity_runs_batchId_idx" ON "activity_runs"("batchId");

-- CreateIndex
CREATE INDEX "activity_runs_postId_idx" ON "activity_runs"("postId");

-- CreateIndex
CREATE INDEX "design_references_companyId_createdAt_idx" ON "design_references"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "brand_looks_packVersionId_idx" ON "brand_looks"("packVersionId");

-- CreateIndex
CREATE INDEX "brand_looks_companyId_position_idx" ON "brand_looks"("companyId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "brand_looks_id_companyId_key" ON "brand_looks"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "brand_looks_companyId_slug_key" ON "brand_looks"("companyId", "slug");

-- CreateIndex
CREATE INDEX "brand_look_compositions_companyId_idx" ON "brand_look_compositions"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "brand_look_compositions_id_companyId_key" ON "brand_look_compositions"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "brand_look_compositions_lookId_kind_position_key" ON "brand_look_compositions"("lookId", "kind", "position");

-- CreateIndex
CREATE UNIQUE INDEX "usage_rules_vaultItemId_key" ON "usage_rules"("vaultItemId");

-- CreateIndex
CREATE UNIQUE INDEX "usage_rules_compositionId_key" ON "usage_rules"("compositionId");

-- CreateIndex
CREATE INDEX "usage_rules_companyId_idx" ON "usage_rules"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "usage_rules_vaultItemId_companyId_key" ON "usage_rules"("vaultItemId", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "usage_rules_compositionId_companyId_key" ON "usage_rules"("compositionId", "companyId");

-- CreateIndex
CREATE INDEX "calendar_entries_companyId_idx" ON "calendar_entries"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_entries_id_companyId_key" ON "calendar_entries"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_entries_companyId_catalogueId_key" ON "calendar_entries"("companyId", "catalogueId");

-- CreateIndex
CREATE INDEX "brand_series_companyId_position_idx" ON "brand_series"("companyId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "brand_series_id_companyId_key" ON "brand_series"("id", "companyId");

-- CreateIndex
CREATE UNIQUE INDEX "brand_series_companyId_slug_key" ON "brand_series"("companyId", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "staff_users_email_key" ON "staff_users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "staff_sessions_token_key" ON "staff_sessions"("token");

-- CreateIndex
CREATE INDEX "staff_sessions_userId_idx" ON "staff_sessions"("userId");

-- CreateIndex
CREATE INDEX "staff_accounts_userId_idx" ON "staff_accounts"("userId");

-- CreateIndex
CREATE INDEX "staff_verifications_identifier_idx" ON "staff_verifications"("identifier");

-- CreateIndex
CREATE INDEX "staff_audit_logs_at_idx" ON "staff_audit_logs"("at");

-- CreateIndex
CREATE INDEX "staff_audit_logs_companyId_idx" ON "staff_audit_logs"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "packs_slug_key" ON "packs"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "pack_versions_packId_version_key" ON "pack_versions"("packId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "pack_versions_packId_hash_key" ON "pack_versions"("packId", "hash");

-- CreateIndex
CREATE UNIQUE INDEX "pack_files_versionId_sha256_key" ON "pack_files"("versionId", "sha256");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "companies" ADD CONSTRAINT "companies_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_settings" ADD CONSTRAINT "company_settings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "buffer_accounts" ADD CONSTRAINT "buffer_accounts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_routes" ADD CONSTRAINT "channel_routes_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_routes" ADD CONSTRAINT "channel_routes_accountId_companyId_fkey" FOREIGN KEY ("accountId", "companyId") REFERENCES "buffer_accounts"("id", "companyId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ai_providers" ADD CONSTRAINT "ai_providers_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "search_settings" ADD CONSTRAINT "search_settings_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vault_items" ADD CONSTRAINT "vault_items_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_batchId_companyId_fkey" FOREIGN KEY ("batchId", "companyId") REFERENCES "batches"("id", "companyId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_seriesId_companyId_fkey" FOREIGN KEY ("seriesId", "companyId") REFERENCES "brand_series"("id", "companyId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_calendarEntryId_companyId_fkey" FOREIGN KEY ("calendarEntryId", "companyId") REFERENCES "calendar_entries"("id", "companyId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_postId_companyId_fkey" FOREIGN KEY ("postId", "companyId") REFERENCES "posts"("id", "companyId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "activity_runs" ADD CONSTRAINT "activity_runs_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_runs" ADD CONSTRAINT "activity_runs_batchId_companyId_fkey" FOREIGN KEY ("batchId", "companyId") REFERENCES "batches"("id", "companyId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "activity_runs" ADD CONSTRAINT "activity_runs_postId_companyId_fkey" FOREIGN KEY ("postId", "companyId") REFERENCES "posts"("id", "companyId") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brand_profiles" ADD CONSTRAINT "brand_profiles_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "design_references" ADD CONSTRAINT "design_references_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_looks" ADD CONSTRAINT "brand_looks_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_looks" ADD CONSTRAINT "brand_looks_packVersionId_fkey" FOREIGN KEY ("packVersionId") REFERENCES "pack_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_look_compositions" ADD CONSTRAINT "brand_look_compositions_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_look_compositions" ADD CONSTRAINT "brand_look_compositions_lookId_companyId_fkey" FOREIGN KEY ("lookId", "companyId") REFERENCES "brand_looks"("id", "companyId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "usage_rules" ADD CONSTRAINT "usage_rules_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usage_rules" ADD CONSTRAINT "usage_rules_vaultItemId_companyId_fkey" FOREIGN KEY ("vaultItemId", "companyId") REFERENCES "vault_items"("id", "companyId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "usage_rules" ADD CONSTRAINT "usage_rules_compositionId_companyId_fkey" FOREIGN KEY ("compositionId", "companyId") REFERENCES "brand_look_compositions"("id", "companyId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "calendar_entries" ADD CONSTRAINT "calendar_entries_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_series" ADD CONSTRAINT "brand_series_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_sessions" ADD CONSTRAINT "staff_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_accounts" ADD CONSTRAINT "staff_accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "staff_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pack_versions" ADD CONSTRAINT "pack_versions_packId_fkey" FOREIGN KEY ("packId") REFERENCES "packs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pack_files" ADD CONSTRAINT "pack_files_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "pack_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Added by hand from here on (CHECK constraints, four foreign keys, then the pack tables' checks and triggers): Prisma's schema language cannot state them. When the
-- baseline is regenerated with `prisma migrate diff --from-empty`, append this block again, in step with the comments in
-- prisma/schema.prisma (Company.status, Membership.role, Invite.role, UsageRule; Post.series, Post.calendarEntry,
-- ActivityRun.batch, ActivityRun.post, Pack.status, PackFile.kind and licence).
ALTER TABLE "companies" ADD CONSTRAINT "companies_status_check" CHECK ("status" IN ('waiting', 'active', 'declined', 'disabled'));
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_check" CHECK ("role" IN ('owner', 'admin', 'editor'));
ALTER TABLE "invites" ADD CONSTRAINT "invites_role_check" CHECK ("role" IN ('admin', 'editor'));
-- A usage rule belongs to exactly one target: a vault item or an own-look composition.
ALTER TABLE "usage_rules" ADD CONSTRAINT "usage_rules_one_target_check" CHECK (("vaultItemId" IS NULL) <> ("compositionId" IS NULL));
ALTER TABLE "usage_rules" ADD CONSTRAINT "usage_rules_when_check" CHECK ("when" IN ('always', 'window', 'occasions'));
ALTER TABLE "usage_rules" ADD CONSTRAINT "usage_rules_minGapDays_check" CHECK ("minGapDays" >= 0);
ALTER TABLE "usage_rules" ADD CONSTRAINT "usage_rules_maxPerBatch_check" CHECK ("maxPerBatch" IS NULL OR "compositionId" IS NOT NULL);

-- Nullable links inside a company, by hand: the composite foreign key would, as Prisma writes SET NULL, also null "companyId"
-- (NOT NULL). PostgreSQL 15+ clears only the named column. The schema says onDelete: NoAction for these four; keep them in step.
ALTER TABLE "posts" DROP CONSTRAINT "posts_seriesId_companyId_fkey";
ALTER TABLE "posts" ADD CONSTRAINT "posts_seriesId_companyId_fkey" FOREIGN KEY ("seriesId", "companyId") REFERENCES "brand_series"("id", "companyId") ON DELETE SET NULL ("seriesId") ON UPDATE RESTRICT;
ALTER TABLE "posts" DROP CONSTRAINT "posts_calendarEntryId_companyId_fkey";
ALTER TABLE "posts" ADD CONSTRAINT "posts_calendarEntryId_companyId_fkey" FOREIGN KEY ("calendarEntryId", "companyId") REFERENCES "calendar_entries"("id", "companyId") ON DELETE SET NULL ("calendarEntryId") ON UPDATE RESTRICT;
ALTER TABLE "activity_runs" DROP CONSTRAINT "activity_runs_batchId_companyId_fkey";
ALTER TABLE "activity_runs" ADD CONSTRAINT "activity_runs_batchId_companyId_fkey" FOREIGN KEY ("batchId", "companyId") REFERENCES "batches"("id", "companyId") ON DELETE SET NULL ("batchId") ON UPDATE RESTRICT;
ALTER TABLE "activity_runs" DROP CONSTRAINT "activity_runs_postId_companyId_fkey";
ALTER TABLE "activity_runs" ADD CONSTRAINT "activity_runs_postId_companyId_fkey" FOREIGN KEY ("postId", "companyId") REFERENCES "posts"("id", "companyId") ON DELETE SET NULL ("postId") ON UPDATE RESTRICT;

-- Template packs. A published version and its files never change (the app only ever inserts them).
ALTER TABLE "packs" ADD CONSTRAINT "packs_status_check" CHECK ("status" IN ('listed', 'hidden'));
ALTER TABLE "pack_files" ADD CONSTRAINT "pack_files_kind_check" CHECK ("kind" IN ('picture', 'font'));
ALTER TABLE "pack_files" ADD CONSTRAINT "pack_files_licence_check" CHECK ("licence" IN ('OFL-1.1', 'CC0-1.0', 'CC-BY-4.0', 'own-drawn'));

CREATE FUNCTION "pack_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A published pack version is immutable';
END;
$$;
CREATE TRIGGER "pack_versions_immutable" BEFORE UPDATE ON "pack_versions" FOR EACH ROW EXECUTE FUNCTION "pack_immutable"();
CREATE TRIGGER "pack_files_immutable" BEFORE UPDATE ON "pack_files" FOR EACH ROW EXECUTE FUNCTION "pack_immutable"();

-- The deployment's storage (PlatformStorage): one row, set by staff in the staff panel. A fixed id makes a second row impossible;
-- an s3 row always carries its endpoint, bucket, public base URL and both encrypted keys.
ALTER TABLE "platform_storage" ADD CONSTRAINT "platform_storage_single_row_check" CHECK ("id" = 'platform');
ALTER TABLE "platform_storage" ADD CONSTRAINT "platform_storage_driver_check" CHECK ("driver" IN ('local', 's3'));
ALTER TABLE "platform_storage" ADD CONSTRAINT "platform_storage_prefix_check" CHECK ("publicPrefix" <> '' AND right("publicPrefix", 1) = '/' AND left("publicPrefix", 6) <> 'packs/');
ALTER TABLE "platform_storage" ADD CONSTRAINT "platform_storage_s3_check" CHECK ("driver" <> 's3' OR ("endpoint" <> '' AND "bucket" <> '' AND "publicBaseUrl" <> '' AND "accessKeyIdEnc" IS NOT NULL AND "secretAccessKeyEnc" IS NOT NULL));
