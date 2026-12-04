#!/usr/bin/env node
// Seeds ONE named company from a brand pack: the pack's vault.json and brand (name, colours, logos, body font) and, when
// SEED_SECRETS_B64 is set, that company's keys, routes and budget. Run by hand on the server, after `npm run build`:
//
//   npm run seed --workspace @qerr/web -- --company <slug or id> --pack brands/<name>
//
// Every part only fills what is empty, so a second run changes nothing. Prints counts and field names, never a value. The work is
// done by the built server code (src/server/seed-cli.ts and seed.ts); this file only starts it.
const cli = await import(new URL('../dist/server/seed-cli.js', import.meta.url).href);
cli.run(process.argv.slice(2));
