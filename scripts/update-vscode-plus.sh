#!/usr/bin/env bash
# Download and install/update the latest ChillGuysStudio/vscode-plus release
# on Linux x64 (RPM / DEB / tar.gz) or macOS ARM64 (Apple Silicon).
set -euo pipefail

REPO="${VSCODE_PLUS_REPO:-ChillGuysStudio/vscode-plus}"
TAG="${1:-latest}"

if [ "$TAG" = "latest" ]; then
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
else
  API_URL="https://api.github.com/repos/${REPO}/releases/tags/${TAG}"
fi

RELEASE_JSON="$(curl -fsSL "$API_URL")"
RELEASE_TAG="$(printf '%s' "$RELEASE_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"])')"
echo "Latest release: ${RELEASE_TAG}"

pick_asset() {
  local pattern="$1"
  printf '%s' "$RELEASE_JSON" | python3 -c '
import json, re, sys
pat = re.compile(sys.argv[1])
for a in json.load(sys.stdin).get("assets", []):
    if pat.search(a["name"]):
        print(a["name"] + "\t" + a["browser_download_url"])
        sys.exit(0)
sys.exit(1)
' "$pattern"
}

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

OS="$(uname -s)"
ARCH="$(uname -m)"

run_sudo() {
  if [ -r /dev/tty ]; then
    sudo "$@" </dev/tty
  else
    sudo "$@"
  fi
}

case "${OS}:${ARCH}" in
  Linux:x86_64)
    if command -v dnf >/dev/null 2>&1 || command -v rpm >/dev/null 2>&1; then
      IFS=$'\t' read -r NAME URL < <(pick_asset '\.rpm$')
      echo "Downloading ${NAME}..."
      curl -fSL -o "${TMPDIR}/${NAME}" "$URL"
      if [ -f /etc/yum.repos.d/vscode.repo ]; then
        echo "Removing upstream Microsoft vscode.repo so dnf won't overwrite your build..."
        run_sudo rm -f /etc/yum.repos.d/vscode.repo
      fi
      if command -v dnf >/dev/null 2>&1; then
        run_sudo dnf install -y --nogpgcheck --allowerasing "${TMPDIR}/${NAME}"
      else
        run_sudo rpm -Uvh --replacepkgs --oldpackage "${TMPDIR}/${NAME}"
      fi
    elif command -v apt-get >/dev/null 2>&1 || command -v dpkg >/dev/null 2>&1; then
      IFS=$'\t' read -r NAME URL < <(pick_asset '\.deb$')
      echo "Downloading ${NAME}..."
      curl -fSL -o "${TMPDIR}/${NAME}" "$URL"
      run_sudo apt-get install -y --allow-downgrades "${TMPDIR}/${NAME}"
    else
      IFS=$'\t' read -r NAME URL < <(pick_asset 'VSCode-linux-x64\.tar\.gz$')
      echo "Downloading ${NAME}..."
      curl -fSL -o "${TMPDIR}/${NAME}" "$URL"
      mkdir -p "$HOME/.local/opt"
      rm -rf "$HOME/.local/opt/VSCode-linux-x64"
      tar -xzf "${TMPDIR}/${NAME}" -C "$HOME/.local/opt"
      mkdir -p "$HOME/.local/bin"
      ln -sf "$HOME/.local/opt/VSCode-linux-x64/bin/code" "$HOME/.local/bin/code"
    fi
    ;;
  Darwin:arm64)
    IFS=$'\t' read -r NAME URL < <(pick_asset 'VSCode-darwin-arm64\.zip$')
    echo "Downloading ${NAME}..."
    curl -fSL -o "${TMPDIR}/${NAME}" "$URL"
    ditto -x -k "${TMPDIR}/${NAME}" "${TMPDIR}/app"
    xattr -cr "${TMPDIR}/app/Visual Studio Code.app" || true
    rm -rf "/Applications/Visual Studio Code.app"
    mv "${TMPDIR}/app/Visual Studio Code.app" "/Applications/Visual Studio Code.app"
    echo "Installed /Applications/Visual Studio Code.app"
    ;;
  *)
    echo "Unsupported platform: ${OS} ${ARCH}" >&2
    exit 1
    ;;
esac

if command -v code >/dev/null 2>&1; then
  code --uninstall-extension maxnoragami.realm-runner >/dev/null 2>&1 || true
fi

echo "Done! Installed Visual Studio Code (${RELEASE_TAG}) with Realm Runner built in."
