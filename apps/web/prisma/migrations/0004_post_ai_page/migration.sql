-- The page the AI wrote for a post's image (services/ai-page-model.ts). Adding a nullable column rewrites no rows.
ALTER TABLE "posts" ADD COLUMN "aiPage" JSONB;
