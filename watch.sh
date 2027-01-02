#!/bin/bash
# Decides what to do about the newest Codex release. Runs in the checkout of this repository.
# state.json is the only memory. It is pushed before anything visible happens, and every visible action
# looks for its own earlier result first, so an interrupted run is simply finished by the next one.
# Everything printed here is public: versions, hashes and states only.
set -euo pipefail
REPO="$GITHUB_REPOSITORY"
OWNER="${REPO%%/*}"
BOT="github-actions[bot]"
PATCH_DIR="$1"     # checkout of the patch repository
WAIT="${WATCH_WAIT:-5}"
MAX_ATTEMPTS=20    # a job gives up after 15 minutes without a free macOS runner
MAX_FAILURES=2     # attempts in which a job really ran and failed

get() { jq -r "$1 // empty" state.json; }
# save <jq filter> [jq options]: updates and pushes state.json.
save() {
  local filter="$1"; shift
  jq "$@" "$filter | .checked = (now | strftime(\"%Y-%m-%d\"))" state.json > state.json.new
  mv state.json.new state.json
  git add state.json
  git commit --quiet -m "state: $(get .current.version) $(get .current.status)"
  git push --quiet
}
find_run() {
  gh api "repos/$REPO/actions/workflows/build.yml/runs?per_page=100" \
    --jq "first(.workflow_runs[] | select(.display_title == \"$1\") | .id) // empty"
}

# Starts the recorded build and waits until GitHub lists it, so the next run finds it.
start() {
  local title n run; title="$(get .current.title)"
  gh workflow run build.yml -R "$REPO" -f title="$title" -f version="$(get .current.version)" \
    -f source="$(get .current.source)" -f patch="$(get .current.patchCommit)" >/dev/null
  for n in 1 2 3 4 5 6 7 8 9 10 11 12; do
    sleep "$WAIT"
    if run="$(find_run "$title")" && [ -n "$run" ]; then echo "build started: $title"; return 0; fi
  done
  echo "build $title was requested but is not listed yet" >&2
  return 1
}

# Sends the pending notice, at most once, then leaves open only an issue that needs the owner.
notify() {
  local kind version title marker body issue number open other
  kind="$(get .current.notify)"
  [ -n "$kind" ] || return 0
  version="$(get .current.version)"; title="Codex $version"
  marker="<!-- $(get .current.title) $kind -->"
  case "$kind" in
    ready) body="$version 可以安装。在 codex-patch 目录运行：\`./install.sh\`" ;;
    conflict) body="补丁打不上 $version，需要更新补丁。更新并推送后会自动重新构建。" ;;
    failed) body="$version 构建失败，已停止重试。在 codex-patch 目录运行 \`./install.sh --logs\` 取回日志。" ;;
  esac
  body="@$OWNER $body"$'\n\n'"$marker"
  # Anyone may open issues here; only the ones this workflow created count.
  gh api "repos/$REPO/issues?state=all&per_page=100&creator=github-actions%5Bbot%5D" \
    --jq "[.[] | select(.user.login == \"$BOT\" and (.title | startswith(\"Codex \")))]" > "$TMP/issues"
  number="$(jq -r --arg t "$title" 'first(.[] | select(.title == $t) | .number) // empty' "$TMP/issues")"
  if [ -z "$number" ]; then
    number="$(gh api "repos/$REPO/issues" -f title="$title" -f body="$body" --jq .number)"
    open=open
  else
    open="$(jq -r --argjson n "$number" '.[] | select(.number == $n) | .state' "$TMP/issues")"
    { jq -r --argjson n "$number" '.[] | select(.number == $n) | .body' "$TMP/issues"
      gh api --paginate "repos/$REPO/issues/$number/comments?per_page=100" --jq ".[] | select(.user.login == \"$BOT\") | .body"
    } > "$TMP/sent"
    grep -qF -- "$marker" "$TMP/sent" || gh api "repos/$REPO/issues/$number/comments" -f body="$body" >/dev/null
  fi
  if [ "$kind" = ready ]; then issue=closed; else issue=open; fi
  [ "$open" = "$issue" ] || gh api -X PATCH "repos/$REPO/issues/$number" -f state="$issue" >/dev/null
  for other in $(jq -r --argjson n "$number" '.[] | select(.state == "open" and .number != $n) | .number' "$TMP/issues"); do
    gh api -X PATCH "repos/$REPO/issues/$other" -f state=closed >/dev/null
  done
  save 'del(.current.notify)'
  echo "notified: $version $kind"
}

# Counts the attempts of a run in which a job ran and failed. A job that never got a runner has no steps.
failures() {
  local n ran count=0
  for ((n = 1; n <= $2; n++)); do
    ran="$(gh api "repos/$REPO/actions/runs/$1/attempts/$n/jobs" \
      --jq 'any(.jobs[]; .conclusion != "success" and (.steps | length) > 0)')" || return 1
    [ "$ran" = false ] || count=$((count + 1))
  done
  echo "$count"
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
notify

LATEST="$(npm view @openai/codex@latest version)"
[[ "$LATEST" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "latest is not a release"; exit 0; }
RECORDED="$(get .current.version)"
VERSION="$(printf '%s\n%s\n' "$RECORDED" "$LATEST" | sort -V | tail -1)"
# Scripts of the patch repository may name its files when they fail, so their messages are dropped.
PATCH="$("$PATCH_DIR/inputs.sh" 2>/dev/null | shasum -a 256 | cut -d' ' -f1)" || { echo "cannot read the patch" >&2; exit 1; }

# A build is under way: see how it went.
if [ "$(get .current.status)" = building ]; then
  TITLE="$(get .current.title)"
  RUN="$(find_run "$TITLE")"
  SAME_PATCH="$([ "$PATCH" = "$(get .current.patch)" ] && echo yes || echo no)"
  if [ -z "$RUN" ]; then
    if [ "$SAME_PATCH" = yes ]; then start; exit 0; fi
  else
    gh api "repos/$REPO/actions/runs/$RUN" --jq '"\(.status) \(.conclusion) \(.run_attempt)"' > "$TMP/run"
    read -r STATUS CONCLUSION ATTEMPT < "$TMP/run"
    if [ "$STATUS" != completed ]; then echo "still building: $TITLE"; exit 0; fi
    if [ "$SAME_PATCH" = no ]; then
      echo "the patch changed during $TITLE"
    elif [ "$CONCLUSION" = success ]; then
      save '.current.status = "ready" | .current.notify = "ready"
        | .ready = (.current | {version, title, source, patch}) + {run: $run}' --argjson run "$RUN"
      notify
    elif [ "$VERSION" = "$RECORDED" ]; then
      FAILED="$(failures "$RUN" "$ATTEMPT")"
      if [ "$FAILED" -ge "$MAX_FAILURES" ] || [ "$ATTEMPT" -ge "$MAX_ATTEMPTS" ]; then
        save '.current.status = "failed" | .current.notify = "failed"'
        notify
      else
        gh run rerun "$RUN" -R "$REPO" --failed >/dev/null
        echo "queued again: $TITLE (attempt $((ATTEMPT + 1)))"
        exit 0
      fi
    fi
  fi
fi

if [ "$VERSION" = "$RECORDED" ] && [ "$PATCH" = "$(get .current.patch)" ] && [ "${REBUILD:-}" != true ]; then
  echo "nothing new: $VERSION is $(get .current.status)"
  # GitHub disables the schedule of a repository without activity for 60 days.
  [ "$(jq '(now - (.checked | strptime("%Y-%m-%d") | mktime)) > 30 * 86400' state.json)" = false ] || save .
  exit 0
fi

# The macOS package is published some minutes after the version itself.
if ! npm view "@openai/codex@$VERSION-darwin-arm64" version > "$TMP/npm" 2>&1; then
  grep -q E404 "$TMP/npm" || { echo "cannot query npm" >&2; exit 1; }
  echo "$VERSION is not completely published yet"
  exit 0
fi
git clone --quiet --depth 1 --branch "rust-v$VERSION" https://github.com/openai/codex.git "$TMP/src" >/dev/null 2>&1 \
  || { echo "cannot check out rust-v$VERSION" >&2; exit 1; }
SOURCE="$(git -C "$TMP/src" rev-parse HEAD)"
PATCH_COMMIT="$(git -C "$PATCH_DIR" rev-parse HEAD)"
CODE=0
"$PATCH_DIR/applies.sh" "$TMP/src" >/dev/null 2>&1 || CODE=$?
case "$CODE" in
  0) STATUS=building ;;
  1) STATUS=conflict ;;
  *) echo "cannot try the patch" >&2; exit 1 ;;
esac
save '.current = {version: $version, patch: $patch, patchCommit: $patchCommit, source: $source, title: $title, status: $status}
  | if $status == "conflict" then .current.notify = "conflict" else . end' \
  --arg version "$VERSION" --arg patch "$PATCH" --arg patchCommit "$PATCH_COMMIT" \
  --arg source "$SOURCE" --arg title "$VERSION-${PATCH:0:12}-$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT" --arg status "$STATUS"
if [ "$STATUS" = conflict ]; then notify; else start; fi
