#!/usr/bin/env bash
# Prepares a server. Copy the folder infra/server to it, and run there as root:
#
#   bash setup.sh app.example.com files.example.com OWNER/REPOSITORY "ssh-ed25519 AAAA... github"
#
# The key is the public half of a pair made for this server. Whoever has the other half can ask for a deployment of a
# version that our workflow signed, and for nothing else.
#
# Run it again to replace that key, or when a new version needs settings that are not there yet. It never changes a
# setting or a secret that exists.
set -euo pipefail
cd "$(dirname "$0")"

die() {
  echo "$*" >&2
  exit 1
}

[ "$(id -u)" = 0 ] || die "Run this as root."
[ $# = 4 ] || die 'Use: bash setup.sh DOMAIN FILES_DOMAIN OWNER/REPOSITORY "SSH PUBLIC KEY"'
domain=$1 files_domain=$2 repository=$3 key=$4
name='^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$'
[[ $domain =~ $name && $files_domain =~ $name ]] || die "Give both names in small letters, such as app.example.com."
[ "$domain" != "$files_domain" ] || die "Files need a name of their own. See settings.example.env."
[[ $repository =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || die "Give the repository as on GitHub: OWNER/REPOSITORY."
[[ $key =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || die "Give the line in the .pub file, of type ed25519."

for tool in curl flock openssl sudo tar; do
  command -v "$tool" >/dev/null || die "$tool is missing."
done
engine=$(docker version --format '{{.Server.Version}}' 2>/dev/null) || die "Docker is missing: https://docs.docker.com/engine/install"
[ "${engine%%.*}" -ge 28 ] || die "Docker $engine is too old. It must be 28 or later."
docker compose version >/dev/null 2>&1 || die "The Compose plugin of Docker is missing."

# --- Folders ---
install -d -m 700 /etc/saas /var/log/saas
install -d -m 755 /var/lib/saas /var/lib/saas/{files,nginx,releases,static}
install -d -m 700 -o 101 -g 101 /var/lib/saas/acme # the user of Nginx in its container

# --- Settings ---
settings=/etc/saas/settings.env
value() { # name, value in the example
  case $1 in
    DOMAIN) echo "$domain" ;;
    FILES_DOMAIN) echo "$files_domain" ;;
    RELEASES) echo "ghcr.io/${repository,,}/release" ;;
    SIGNED_BY)
      echo "--certificate-identity=https://github.com/$repository/.github/workflows/release.yml@refs/heads/main" \
        "--certificate-oidc-issuer=https://token.actions.githubusercontent.com"
      ;;
    *_PASSWORD | STORAGE_ACCESS_KEY_ID | STORAGE_SECRET_ACCESS_KEY | AI_SERVICE_SECRETS) openssl rand -hex 24 ;;
    APP_SECRET_KEYS) echo "$(date +%Y%m%d):$(openssl rand -base64 32)" ;;
    AUTH_SIGNING_KEYS) echo "$(date +%Y%m%d):$(openssl genpkey -algorithm ed25519 -outform DER | openssl base64 -A)" ;;
    *) echo "$2" ;;
  esac
}
new=
[ -e "$settings" ] || new=yes
touch "$settings"
chmod 600 "$settings"
missing=$(
  while IFS= read -r line; do
    if [[ ! $line =~ ^[A-Z_]+= ]]; then
      [ -z "$new" ] || echo "$line"
    elif ! grep -q "^${line%%=*}=" "$settings"; then
      echo "${line%%=*}=$(value "${line%%=*}" "${line#*=}")"
    fi
  done <settings.example.env
)
[ -z "$missing" ] || echo "$missing" >>"$settings"

# --- Who may deploy ---
install -m 755 saas /usr/local/bin/saas
id deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/sh deploy
usermod --password '*' deploy # no password is right, but the key is
install -d -m 755 /home/deploy/.ssh
# Everything that this key asks for is handed to `saas` as one text. No shell, no files, no way to other computers.
# shellcheck disable=SC2016 # The shell of the login fills it in.
printf 'restrict,command="sudo /usr/local/bin/saas remote \\"$SSH_ORIGINAL_COMMAND\\"" %s\n' "$key" >/home/deploy/.ssh/authorized_keys
chmod 644 /home/deploy/.ssh/authorized_keys
echo 'deploy ALL=(root) NOPASSWD: /usr/local/bin/saas remote *' >/etc/sudoers.d/saas
chmod 440 /etc/sudoers.d/saas

echo "Ready. Look through $settings, then run: saas deploy VERSION"
echo "On GitHub, the environment of this server needs these two variables:"
echo "DOMAIN=$domain"
echo "KNOWN_HOSTS=$domain $(cut -d ' ' -f 1,2 /etc/ssh/ssh_host_ed25519_key.pub)"
