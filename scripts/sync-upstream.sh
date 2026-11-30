#!/usr/bin/env bash
# Rebase vscode-plus customizations onto a new upstream microsoft/vscode stable release tag
# and optionally tag + push to trigger a fresh multi-platform GitHub Release build.
#
# Usage: ./scripts/sync-upstream.sh <upstream-tag>   (e.g. ./scripts/sync-upstream.sh 1.149.0)
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <upstream-tag>  (e.g. 1.149.0)" >&2
  exit 1
fi

NEW_TAG="$1"
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/microsoft/vscode.git
git fetch --depth 1 upstream "tag" "$NEW_TAG"

OLD_BASE="$(git merge-base HEAD main 2>/dev/null || git rev-list --max-parents=0 HEAD)"
echo "Rebasing local commits onto upstream tag ${NEW_TAG}..."
git rebase --onto "$NEW_TAG" "$OLD_BASE" main

echo "Rebased cleanly onto ${NEW_TAG}."
echo "To push and build new installers for Linux x64 and macOS ARM64:"
echo "  git push origin main --force-with-lease"
echo "  git tag -f v${NEW_TAG} && git push origin v${NEW_TAG} --force"
