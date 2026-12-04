import { defineConfig } from 'prisma/config';

// The staff app shares the company app's database and generates its client from that app's schema. Only apps/web migrates;
// this app never runs `prisma migrate` (it has no migrations path and no migrate script).
export default defineConfig({
  schema: '../web/prisma/schema.prisma',
});
