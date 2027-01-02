#!/bin/bash
# Checks out the private patch repository: fetch-patch.sh <commit or branch> <new directory>
# Reads the read-only deploy key from PATCH_KEY. Prints nothing about the repository's contents; the log is public.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
printf '%s\n' "$PATCH_KEY" > "$TMP/key"
export GIT_SSH_COMMAND="ssh -i $TMP/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$HERE/github_known_hosts"
git init --quiet "$2"
{ git -C "$2" fetch --quiet --depth 1 git@github.com:fengbaolong/codex-patch.git "$1" \
    && git -C "$2" checkout --quiet --detach FETCH_HEAD; } >/dev/null 2>&1 \
  || { echo "cannot fetch the patch repository" >&2; exit 1; }
