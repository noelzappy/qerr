#!/bin/sh
# With no argument: apply database migrations, then start the web app. A failed migration stops the container, so a bad release
# never runs against a half-migrated database.
# With `staff`: start the staff app. It never migrates (only apps/web does) and refuses to start until the migrations are applied.
set -eu
if [ "${1:-}" = staff ]; then
  cd /srv/qerr/apps/staff
  exec npm start
fi
cd /srv/qerr/apps/web
npm run migrate
exec npm start
