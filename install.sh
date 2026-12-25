#!/bin/sh
# Installs GSE on macOS: curl -fsSL https://raw.githubusercontent.com/erostalevi/GSE/main/install.sh | sh
# Everything is inside main(), so a half-downloaded script does nothing.
set -eu

NODE_LINE=latest-v24.x

main() {
  repo_url="${GSE_REPO:-https://github.com/erostalevi/GSE.git}"
  home="${GSE_HOME:-$HOME/.gse}"
  # What the user's own terminal searches, before anything is added here.
  shell_path="$PATH"

  [ "$(uname -s)" = Darwin ] || fail "GSE supports macOS only for now"
  need_git
  [ -x "$home/node/bin/node" ] && PATH="$home/node/bin:$PATH"
  node_works || install_node

  if [ -d "$home/repo/.git" ]; then
    git -C "$home/repo" fetch --quiet --tags origin
    git -C "$home/repo" reset --quiet --hard origin/main
  else
    mkdir -p "$home"
    git clone --quiet "$repo_url" "$home/repo"
  fi
  GSE_HOME="$home" GSE_SHELL_PATH="$shell_path" node "$home/repo/install.mjs" "$@"
}

# On a new Mac, git arrives with Apple's Command Line Tools.
need_git() {
  if [ "$(command -v git || true)" = /usr/bin/git ] && ! xcode-select -p >/dev/null 2>&1; then
    echo "Installing Apple's Command Line Tools (for git). Accept the window that opens..."
    xcode-select --install >/dev/null 2>&1 || true
    waited=0
    until xcode-select -p >/dev/null 2>&1; do
      [ "$waited" -lt 1800 ] || fail "the Command Line Tools were not installed; run this again once they are"
      sleep 5
      waited=$((waited + 5))
    done
  fi
  command -v git >/dev/null 2>&1 || fail "git is required: https://git-scm.com"
}

node_works() {
  command -v npm >/dev/null 2>&1 && command -v node >/dev/null 2>&1 &&
    node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'
}

# A private copy for GSE, checked against the published checksum. Nothing else on the Mac changes.
install_node() {
  case "$(uname -m)" in
    arm64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) fail "unsupported processor: $(uname -m)" ;;
  esac
  base="${GSE_NODE_MIRROR:-https://nodejs.org/dist}/$NODE_LINE"
  line="$(curl -fsSL "$base/SHASUMS256.txt" | grep "darwin-$arch\.tar\.gz\$")" || fail "could not find a Node download"
  sum="${line%% *}"
  file="${line##* }"
  case "$file" in node-v[0-9]*-darwin-"$arch".tar.gz) ;; *) fail "unexpected Node download: $file" ;; esac
  case "$file" in */*) fail "unexpected Node download: $file" ;; esac

  echo "Downloading Node for GSE ($file)..."
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$base/$file" -o "$tmp/node.tar.gz" || fail "could not download Node"
  [ "$(shasum -a 256 "$tmp/node.tar.gz" | cut -d ' ' -f 1)" = "$sum" ] || fail "the Node download does not match its checksum"
  rm -rf "$home/node"
  mkdir -p "$home/node"
  tar -xzf "$tmp/node.tar.gz" -C "$home/node" --strip-components 1
  PATH="$home/node/bin:$PATH"
  node_works || fail "the downloaded Node does not run"
}

fail() {
  echo "gse install: $1" >&2
  exit 1
}

main "$@"
