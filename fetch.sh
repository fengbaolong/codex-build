#!/bin/bash
# Checks out the private repository at the commit its build <id> asks for: fetch.sh <id> <new directory>
# The request is left in <directory>/../request.json. Reads the read-only deploy key from PATCH_KEY.
# The log is public: this prints nothing but one fixed message.
set -euo pipefail
ID="$1"; DIR="$2"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
printf '%s\n' "$PATCH_KEY" > "$TMP/key"
export GIT_SSH_COMMAND="ssh -i $TMP/key -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$HERE/github_known_hosts"
SOURCE=git@github.com:fengbaolong/codex-patch.git
{
  git init --quiet "$DIR" \
    && git -C "$DIR" fetch --quiet --depth 1 "$SOURCE" state \
    && git -C "$DIR" show FETCH_HEAD:state.json > "$TMP/state.json" \
    && COMMIT="$(jq -er --arg id "$ID" '.current | select(.id == $id) | .patchCommit' "$TMP/state.json")" \
    && git -C "$DIR" fetch --quiet --depth 1 "$SOURCE" "$COMMIT" \
    && git -C "$DIR" checkout --quiet --detach FETCH_HEAD \
    && jq .current "$TMP/state.json" > "$(dirname "$DIR")/request.json"
} >/dev/null 2>&1 || { echo "cannot fetch the build request" >&2; exit 1; }
