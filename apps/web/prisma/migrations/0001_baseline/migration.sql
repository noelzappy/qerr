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
    "role" TEXT NOT NULL DEFAULT 'editor',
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
CREATE TABLE "invites" (
    "id" TEXT NOT NULL,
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
    "network" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "channelName" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "channel_routes_pkey" PRIMARY KEY ("network")
);

-- CreateTable
CREATE TABLE "ai_providers" (
    "id" TEXT NOT NULL,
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
    "id" TEXT NOT NULL DEFAULT 'search',
    "kind" TEXT NOT NULL,
    "keyCipher" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "keyLast4" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "vault_items" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "sourceUrl" TEXT,
    "sourceNotes" TEXT,
    "recordedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'unconfirmed',
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),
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
    "brandId" TEXT NOT NULL DEFAULT 'brand',
    "licence" TEXT,
    "licenceNotes" TEXT,
    "peoplePresent" BOOLEAN NOT NULL DEFAULT false,
    "consentRecorded" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "vault_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batches" (
    "id" TEXT NOT NULL,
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

    CONSTRAINT "posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deliveries" (
    "id" TEXT NOT NULL,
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
    "id" TEXT NOT NULL DEFAULT 'brand',
    "settings" JSONB NOT NULL,
    "advanced" JSONB NOT NULL DEFAULT '{}',
    "map" JSONB,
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

    CONSTRAINT "brand_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "design_references" (
    "id" TEXT NOT NULL,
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
    "brandId" TEXT NOT NULL DEFAULT 'brand',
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

    CONSTRAINT "brand_looks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brand_look_compositions" (
    "id" TEXT NOT NULL,
    "lookId" TEXT NOT NULL,
    "brandId" TEXT NOT NULL DEFAULT 'brand',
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
CREATE TABLE "brand_series" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL DEFAULT 'brand',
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
CREATE UNIQUE INDEX "invites_tokenHash_key" ON "invites"("tokenHash");

-- CreateIndex
CREATE INDEX "invites_email_idx" ON "invites"("email");

-- CreateIndex
CREATE INDEX "audit_logs_at_idx" ON "audit_logs"("at");

-- CreateIndex
CREATE INDEX "audit_logs_action_idx" ON "audit_logs"("action");

-- CreateIndex
CREATE UNIQUE INDEX "buffer_accounts_name_key" ON "buffer_accounts"("name");

-- CreateIndex
CREATE INDEX "channel_routes_accountId_idx" ON "channel_routes"("accountId");

-- CreateIndex
CREATE INDEX "ai_calls_at_idx" ON "ai_calls"("at");

-- CreateIndex
CREATE INDEX "ai_calls_batchId_idx" ON "ai_calls"("batchId");

-- CreateIndex
CREATE INDEX "vault_items_kind_idx" ON "vault_items"("kind");

-- CreateIndex
CREATE INDEX "vault_items_status_idx" ON "vault_items"("status");

-- CreateIndex
CREATE INDEX "vault_items_brandId_role_idx" ON "vault_items"("brandId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "batches_name_key" ON "batches"("name");

-- CreateIndex
CREATE INDEX "batches_ownerId_idx" ON "batches"("ownerId");

-- CreateIndex
CREATE INDEX "posts_batchId_idx" ON "posts"("batchId");

-- CreateIndex
CREATE INDEX "posts_seriesId_idx" ON "posts"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "posts_batchId_postKey_key" ON "posts"("batchId", "postKey");

-- CreateIndex
CREATE UNIQUE INDEX "deliveries_postId_network_key" ON "deliveries"("postId", "network");

-- CreateIndex
CREATE INDEX "activity_runs_status_idx" ON "activity_runs"("status");

-- CreateIndex
CREATE INDEX "activity_runs_createdAt_idx" ON "activity_runs"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "activity_runs_batchId_idx" ON "activity_runs"("batchId");

-- CreateIndex
CREATE INDEX "design_references_createdAt_idx" ON "design_references"("createdAt");

-- CreateIndex
CREATE INDEX "brand_looks_brandId_position_idx" ON "brand_looks"("brandId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "brand_looks_brandId_slug_key" ON "brand_looks"("brandId", "slug");

-- CreateIndex
CREATE INDEX "brand_look_compositions_brandId_idx" ON "brand_look_compositions"("brandId");

-- CreateIndex
CREATE UNIQUE INDEX "brand_look_compositions_lookId_kind_position_key" ON "brand_look_compositions"("lookId", "kind", "position");

-- CreateIndex
CREATE INDEX "brand_series_brandId_position_idx" ON "brand_series"("brandId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "brand_series_brandId_slug_key" ON "brand_series"("brandId", "slug");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "channel_routes" ADD CONSTRAINT "channel_routes_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "buffer_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "batches" ADD CONSTRAINT "batches_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "brand_series"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_runs" ADD CONSTRAINT "activity_runs_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_runs" ADD CONSTRAINT "activity_runs_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brand_look_compositions" ADD CONSTRAINT "brand_look_compositions_lookId_fkey" FOREIGN KEY ("lookId") REFERENCES "brand_looks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

