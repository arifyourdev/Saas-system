#!/usr/bin/env bash
# Puts the version in this folder into service. The version before it goes on answering until this one does, and again if
# this one fails. Started by `saas`, which has checked where the folder comes from and that nothing else is being deployed.
#
#   deploy.sh deploy | rollback
set -euo pipefail

here=$(dirname "$(realpath "$0")")
settings=/etc/saas/settings.env
data=/var/lib/saas
version=$(cat "$here/version")
# Nginx follows this link: blue, green, or nothing on a new server.
live=$(readlink "$data/nginx/live" || true)
if [ "$live" = blue ]; then next=green; else next=blue; fi
export COLOR=$next

say() { echo "$(date +%T) $*"; }
in_service() { cat "$data/nginx/live/version" 2>/dev/null || echo nothing; }
setting() { sed -n "s/^$1=//p" "$settings" | tail -n 1; }
domain=$(setting DOMAIN)

# What stays: Nginx, databases, files. Going back concerns only the application, so that uses the file of the last
# deployment: a database cannot always read what a newer version of itself has written.
stays=$here/compose.yaml
[ "$1" = deploy ] || stays=$data/compose.yaml
mail=()
[ -n "$(setting SMTP_URL)" ] || mail=(--profile mail)
base() { docker compose --progress quiet --env-file "$settings" --file "$stays" "${mail[@]}" "$@"; }
# What changes: one version of the application.
ai=()
[ -z "$(setting OPENAI_API_KEY)" ] || ai=(--profile ai)
app() {
  docker compose --progress quiet --env-file "$settings" --env-file "$here/images.env" --file "$here/compose.app.yaml" \
    "${ai[@]}" "$@"
}

# The reasons stay on this server. What is printed here can end up in a public log of GitHub.
fail() { # what is wrong, and the part that knows more
  say "$1 Still in service: $(in_service). To see why: docker compose --project-name saas-${2:-$next} logs --tail 50"
  docker compose --project-name "saas-$next" stop >/dev/null 2>&1 || true
  exit 1
}

# Nginx and PgBouncer read their configuration again, without losing a request or a connection. Not with `docker kill`:
# Docker would take them for stopped on purpose, and leave them off the next time the server starts.
reread() { base exec -T "$1" kill -HUP 1; }

lead_to() {
  ln --symbolic --force --no-dereference "$1" "$data/nginx/.live"
  mv --no-target-directory "$data/nginx/.live" "$data/nginx/live"
  # Starts it on a new server, and replaces it if this release brings another version of Nginx.
  base up --detach nginx
  reread nginx
}

# What a visitor gets, through Nginx. Whether the certificate is right is checked from outside, by GitHub.
answers() {
  local visit=(curl --silent --insecure --max-time 5 --resolve "$domain:443:127.0.0.1")
  [[ $("${visit[@]}" "https://$domain/health") == *"\"$version\""* ]] &&
    "${visit[@]}" --fail --output /dev/null "https://$domain/v1/plans"
}

say "Version $version goes to $next. In service now: $(in_service)"

# First everything that comes from elsewhere. If that fails, nothing has changed.
base --profile front --profile setup pull --quiet --policy missing
app --profile migrate pull --quiet --policy missing

if [ "$1" = deploy ]; then
  say "Databases, storage and virus scanner"
  cp -R "$here/files/." "$data/files/"
  if ! base up --detach --wait --wait-timeout 300; then
    if [ -n "$live" ]; then
      say "Back to what ran before, with the settings of that time"
      stays=$data/compose.yaml
      settings=$data/settings.env
      base up --detach --wait || true
    fi
    fail "One of them does not start." base
  fi
  cp "$here/compose.yaml" "$settings" "$data/"
  base run --rm storage-setup
  reread pgbouncer

  # The version in service goes on with the changed database, so a migration only ever adds. See docs/delivery/README.md.
  say "Migrations"
  migrated=yes
  app run --rm migrate || migrated=
  # What the database has now, for the way back in `saas`. Also after a failure, because those before it stay.
  base exec -T postgres psql -U postgres -d saas -Atc 'select version from app.schema_migrations order by 1' >"$data/migrations.new"
  cmp --quiet "$data/migrations.new" "$data/migrations" || in_service >"$data/migrated-from"
  mv "$data/migrations.new" "$data/migrations"
  [ -n "$migrated" ] || fail "A migration failed."
fi

say "Starting $next"
app up --detach --wait --wait-timeout "$(setting READY_WITHIN)" || fail "It does not get ready."

# The files of the pages, for Nginx. Also those of the version that is leaving: pages that are open in a browser ask for
# them for some time, so they count as new once more, and stay for a week.
mkdir -p "$data/static/_next"
for color in $live $next; do
  docker cp "saas-$color-web-1:/app/apps/web/.next/static" - | tar --extract --touch --directory "$data/static/_next"
done
find "$data/static" -type f -mtime +7 -delete

mkdir -p "$data/nginx/$next"
cp "$here/unavailable.html" "$here/version" "$data/nginx/$next/"
sed -e "s|@DOMAIN@|$domain|g" -e "s|@FILES_DOMAIN@|$(setting FILES_DOMAIN)|g" -e "s|@COLOR@|$next|g" \
  -e "s|@ACME_URL@|$(setting ACME_URL)|g" -e "s|@ACME_CA@|$(setting ACME_CA)|g" "$here/nginx.conf" >"$data/nginx/$next/nginx.conf"
# With the Nginx that is going to run, which is not always the one that runs now.
base run --rm --no-deps -T --entrypoint nginx nginx -t -q -c "/etc/nginx/saas/$next/nginx.conf" ||
  fail "Nginx does not accept its configuration."

say "Visitors go to $next"
lead_to "$next"
# On a new server, the certificate has to come first.
patience=$((SECONDS + ($([ -n "$live" ] && echo 10 || echo 180))))
until answers; do
  if ((SECONDS > patience)); then
    if [ -z "$live" ]; then
      echo "$version" >"$data/history"
      say "No answer at https://$domain. Do both names lead to this server, and are the ports 80 and 443 open?"
      say "Nginx asks for the certificates again every minute, so nothing has to be deployed again."
      exit 1
    fi
    lead_to "$live"
    fail "It does not answer as it should."
  fi
  sleep 1
done

# The versions that were in service, the present one last. Going back to one takes out those after it.
touch "$data/history"
if grep -q "^$version$" "$data/history"; then sed -i "/^$version$/q" "$data/history"; else echo "$version" >>"$data/history"; fi
install -m 755 "$here/saas" /usr/local/bin/saas

if [ -n "$live" ]; then
  say "In service. Stopping $live"
  sleep 5 # for requests that are still on their way through the earlier processes of Nginx
  docker compose --project-name "saas-$live" stop >/dev/null 2>&1
fi

# The last five can come back without a download.
touch "$here"
find "$data/releases" -mindepth 1 -maxdepth 1 -printf '%T@ %p\n' | sort -rn | tail -n +6 | cut -d ' ' -f 2 | while read -r old; do
  # Docker refuses those that are still in use, and goes on with the next.
  grep -o -h -E '[^ =]+@sha256:[0-9a-f]{64}' "$old/images.env" "$old/compose.yaml" | xargs docker image rm >/dev/null 2>&1 || true
  rm -rf "$old"
done

say "Done. Version $version is in service."
