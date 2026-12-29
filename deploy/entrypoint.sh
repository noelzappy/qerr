#!/bin/sh
# With no argument: apply database migrations, then start the web app. A failed migration stops the container, so a bad release
# never runs against a half-migrated database.
# With `renderer`: start the process that draws the pages the AI writes. It needs no database, no keys and no network.
# With `staff`: start the staff app. It never migrates (only apps/web does) and refuses to start until the migrations are applied.
set -eu
if [ "${1:-}" = staff ]; then
  cd /srv/qerr/apps/staff
  exec npm start
fi
if [ "${1:-}" = renderer ]; then
  cd /srv/qerr/apps/web
  exec node dist/server/renderer/main.js
fi
cd /srv/qerr/apps/web
npm run migrate
exec npm start
