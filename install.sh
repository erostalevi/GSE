#!/bin/sh
# Installs GSE for the current user: curl -fsSL https://raw.githubusercontent.com/erostalevi/GSE/main/install.sh | sh
# Everything is inside main(), so a half-downloaded script does nothing.
set -eu

main() {
  repo_url="${GSE_REPO:-https://github.com/erostalevi/GSE.git}"
  home="${GSE_HOME:-$HOME/.gse}"

  command -v git >/dev/null 2>&1 || fail "git is required: https://git-scm.com"
  command -v node >/dev/null 2>&1 || fail "Node 22.18 or newer is required: https://nodejs.org"
  command -v npm >/dev/null 2>&1 || fail "npm is required (it ships with Node)"
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' \
    || fail "Node 22.18 or newer is required, found $(node --version)"

  if [ -d "$home/repo/.git" ]; then
    git -C "$home/repo" fetch --quiet --tags origin
    git -C "$home/repo" reset --quiet --hard origin/main
  else
    mkdir -p "$home"
    git clone --quiet "$repo_url" "$home/repo"
  fi
  GSE_HOME="$home" node "$home/repo/install.mjs" "$@"
}

fail() {
  echo "gse install: $1" >&2
  exit 1
}

main "$@"
