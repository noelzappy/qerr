// Where a brand graphic or cut-out is used, so it is not deleted from under a post or a look. Returns plain phrases for a message
// ("2 posts"); empty when nothing uses it. The engine step adds the place a look's pieces name a graphic to this list.
// Raw SQL (a text search inside JSON), so every table it reads is filtered on the company by hand; company-scope-lint.spec.ts
// allows it for that reason.
import type { Deps } from '../deps.js';
import type { CompanyScope } from '../scope.js';

export async function graphicUsage(scope: CompanyScope, deps: Pick<Deps, 'prisma'>, id: string): Promise<string[]> {
  const like = `%${id}%`;
  const company = scope.companyId;
  const [posts, looks] = await Promise.all([
    deps.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM posts WHERE "companyId" = ${company} AND status <> 'removed' AND (design::text LIKE ${like} OR ${id} = ANY(sources))`,
    deps.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT (SELECT count(*) FROM brand_looks WHERE "companyId" = ${company} AND definition::text LIKE ${like}) + (SELECT count(*) FROM brand_look_compositions WHERE "companyId" = ${company} AND (definition::text LIKE ${like} OR draft::text LIKE ${like})) AS n`,
  ]);
  const out: string[] = [];
  const p = Number(posts[0]?.n ?? 0);
  const l = Number(looks[0]?.n ?? 0);
  if (p) out.push(`${p} ${p === 1 ? 'post' : 'posts'}`);
  if (l) out.push(l === 1 ? '1 look design' : `${l} look designs`);
  return out;
}
