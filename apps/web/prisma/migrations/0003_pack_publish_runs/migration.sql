-- Pack checks and publishes run in the background in the staff app, one at a time; each has a row here with its status and progress.
CREATE TABLE "pack_publish_runs" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "slug" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "looksDone" INTEGER NOT NULL DEFAULT 0,
    "looksTotal" INTEGER NOT NULL DEFAULT 0,
    "currentLook" TEXT,
    "problems" JSONB NOT NULL DEFAULT '[]',
    "result" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "pack_publish_runs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "pack_publish_runs_status_idx" ON "pack_publish_runs"("status");

ALTER TABLE "pack_publish_runs" ADD CONSTRAINT "pack_publish_runs_kind_check" CHECK ("kind" IN ('check', 'publish'));
ALTER TABLE "pack_publish_runs" ADD CONSTRAINT "pack_publish_runs_status_check" CHECK ("status" IN ('queued', 'running', 'done', 'failed'));
ALTER TABLE "pack_publish_runs" ADD CONSTRAINT "pack_publish_runs_progress_check" CHECK ("looksDone" >= 0 AND "looksTotal" >= 0 AND "looksDone" <= "looksTotal");
