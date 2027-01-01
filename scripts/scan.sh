#!/bin/sh
# Looks for weaknesses in what we wrote ourselves, and for secrets in any commit. Needs Git and Docker.
#
#   sh scripts/scan.sh              everything
#   sh scripts/scan.sh code         one part, or several, by their names in infra/compose/compose.scan.yaml
cd "$(dirname "$0")/.." || exit 1
dc="docker compose --progress quiet -f infra/compose/compose.scan.yaml"
parts=${*:-$($dc config --services)}
trap '$dc down --volumes --timeout 1' EXIT

# Programs of other people get to see what Git knows: no packages, and above all not .env.
{ git ls-files -co --exclude-standard | grep -vxF "$(git ls-files -d)"; echo .git; } |
  tar -cf - -T - | $dc run --rm -T source || exit
# All of them at the same time.
# shellcheck disable=SC2086 # Each word is one part.
$dc up --detach $parts || exit

found=
for part in $parts; do
  if [ "$(docker wait "saas-scan-$part-1")" = 0 ]; then
    echo "fine: $part"
  else
    found="$found $part"
    $dc logs --no-log-prefix "$part"
  fi
done
[ -z "$found" ] || echo "Look at:$found" >&2
[ -z "$found" ]
