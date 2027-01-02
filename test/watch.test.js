// Runs the real watch.sh with real git and jq. GitHub and npm are test/bin; openai/codex and the patch are small repositories.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const SECRET = "private patch line";
const DONE = [{}];
const ok = { conclusion: "success", steps: DONE };
const broke = { conclusion: "failure", steps: DONE };
const idle = { conclusion: "cancelled", steps: [] };

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (...p) => path.join(dir, ...p);
  fs.writeFileSync(at("gitconfig"), `[user]\nname=t\nemail=t@example.com\n[init]\ndefaultBranch=main\n[protocol "file"]\nallow=always\n` +
    `[url "${at("codex")}"]\ninsteadOf=https://github.com/openai/codex.git\n`);
  const env = { PATH: `${path.join(__dirname, "bin")}:${process.env.PATH}`, HOME: dir, GIT_CONFIG_GLOBAL: at("gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1", WORLD: at("world.json"), GITHUB_REPOSITORY: "me/codex-build", WATCH_WAIT: "0", TMPDIR: dir };
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const world = () => JSON.parse(fs.readFileSync(env.WORLD));
  const edit = (change) => { const w = world(); change(w); fs.writeFileSync(env.WORLD, JSON.stringify(w)); };
  fs.writeFileSync(env.WORLD, JSON.stringify({ latest: "1.0.0", runs: [], issues: [], actions: [] }));

  fs.mkdirSync(at("codex")); git(at("codex"), "init", "-q");
  const release = (version, line = "original") => {
    fs.writeFileSync(at("codex", "secret_file.rs"), `${line}\n`);
    git(at("codex"), "add", "."); git(at("codex"), "commit", "-q", "--allow-empty", "-m", version); git(at("codex"), "tag", `rust-v${version}`);
    edit((w) => { w.latest = version; });
  };
  fs.mkdirSync(at("patch")); git(at("patch"), "init", "-q");
  const patch = (from, comment = "") => {
    fs.writeFileSync(at("patch", "change.diff"), `${comment}diff --git a/secret_file.rs b/secret_file.rs\n--- a/secret_file.rs\n+++ b/secret_file.rs\n@@ -1 +1 @@\n-${from}\n+${SECRET}\n`);
    fs.writeFileSync(at("patch", "inputs.sh"), '#!/bin/bash\ncd "$(dirname "$0")" && shasum -a 256 change.diff\n', { mode: 0o755 });
    fs.writeFileSync(at("patch", "applies.sh"), `#!/bin/bash\n[ -z "$APPLIES_BROKEN" ] || exit 128\ngit -C "$1" apply --check "${at("patch", "change.diff")}"\n`, { mode: 0o755 });
    git(at("patch"), "add", "."); git(at("patch"), "commit", "-q", "-m", "patch");
  };
  fs.mkdirSync(at("origin.git")); git(at("origin.git"), "init", "-q", "--bare");
  git(dir, "clone", "-q", at("origin.git"), "first");
  fs.copyFileSync(path.join(root, "watch.sh"), at("first", "watch.sh")); fs.chmodSync(at("first", "watch.sh"), 0o755);
  fs.writeFileSync(at("first", "state.json"), "{}\n");
  git(at("first"), "add", "."); git(at("first"), "commit", "-q", "-m", "first"); git(at("first"), "push", "-q");

  let runId = 0;
  const output = [];
  // Every watch starts from a fresh checkout, as on GitHub.
  const watch = (extra = {}) => {
    fs.rmSync(at("checkout"), { recursive: true, force: true });
    git(dir, "clone", "-q", at("origin.git"), "checkout");
    const r = spawnSync("./watch.sh", [at("patch")], { cwd: at("checkout"), env: { ...env, GITHUB_RUN_ID: String(++runId), GITHUB_RUN_ATTEMPT: "1", ...extra }, encoding: "utf8" });
    output.push(r.stdout + r.stderr);
    return r;
  };
  const run = (extra) => { const r = watch(extra); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  const state = () => JSON.parse(git(at("origin.git"), "show", "main:state.json"));
  // The newest run ends one attempt with these jobs.
  const finish = (...jobs) => edit((w) => {
    Object.assign(w.runs[0], { status: "completed", conclusion: jobs.every((j) => j === ok) ? "success" : "failure" });
    w.runs[0].attempts.push(jobs);
  });
  const notices = () => world().issues.slice().reverse().flatMap((i) => [i.body, ...i.comments.map((c) => c.body)])
    .filter((b) => b.includes("<!--")).map((b) => b.match(/<!-- (\S+?)-.* (\w+) -->/).slice(1).join(" "));
  const builds = () => world().actions.filter((a) => a === "dispatch").length;
  return { at, git, world, edit, release, patch, watch, run, state, finish, notices, builds, output };
}
function ready(t) {
  const s = setup(t);
  s.release("1.0.0"); s.patch("original"); s.run(); s.finish(ok, ok); s.run();
  return s;
}

test("AB1: a new release is built from fixed commits and reported once", (t) => {
  const s = setup(t);
  s.release("1.0.0"); s.patch("original");
  s.run();
  assert.deepEqual(s.world().runs[0].inputs, { title: s.state().current.title, version: "1.0.0",
    source: s.git(s.at("codex"), "rev-parse", "HEAD"), patch: s.git(s.at("patch"), "rev-parse", "HEAD") });
  assert.match(s.run(), /still building/);
  assert.deepEqual(s.notices(), []);
  s.finish(ok, ok);
  s.run(); s.run();
  assert.deepEqual(s.notices(), ["1.0.0 ready"]);
  assert.match(s.world().issues[0].body, /@me .*1\.0\.0 .*install\.sh/);
  assert.equal(s.world().issues[0].state, "closed");
  assert.equal(s.state().ready.run, s.world().runs[0].id);
  assert.equal(s.builds(), 1);
});

test("AB2: nothing happens without a higher release", (t) => {
  const s = ready(t);
  for (const latest of ["1.0.0", "0.9.9", "1.1.0-alpha.1"]) { s.edit((w) => { w.latest = latest; }); s.run(); }
  assert.equal(s.builds(), 1); assert.equal(s.notices().length, 1);
});

test("AB2: versions compare as numbers", (t) => {
  const s = setup(t); s.patch("original");
  s.release("1.9.0"); s.run(); s.finish(ok, ok); s.run();
  s.release("1.10.0"); s.run();
  assert.equal(s.state().current.version, "1.10.0");
});

test("AB3, AB9: a conflict is reported once and a new patch builds again", (t) => {
  const s = ready(t);
  s.release("1.1.0", "changed upstream");
  s.run(); s.run();
  assert.equal(s.builds(), 1);
  assert.deepEqual(s.notices(), ["1.0.0 ready", "1.1.0 conflict"]);
  assert.equal(s.world().issues[0].state, "open");
  s.patch("changed upstream");
  s.run(); s.finish(ok, ok); s.run();
  assert.deepEqual(s.notices(), ["1.0.0 ready", "1.1.0 conflict", "1.1.0 ready"]);
  assert.equal(s.world().issues.length, 2);
  assert.equal(s.world().issues[0].state, "closed");
});

test("AB3: an open notice of an older version is closed by the next one", (t) => {
  const s = ready(t);
  s.release("1.1.0", "changed upstream"); s.run();
  s.release("1.2.0", "original"); s.run(); s.finish(ok, ok); s.run();
  assert.deepEqual(s.world().issues.map((i) => i.state), ["closed", "closed", "closed"]);
});

test("a failed checkout is not a conflict", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original");
  s.edit((w) => { w.latest = "9.9.9"; }); // no such tag
  assert.notEqual(s.watch().status, 0);
  assert.deepEqual(s.state(), {});
  assert.deepEqual(s.notices(), []);
});

test("a release without its macOS package waits", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original"); s.edit((w) => { w.unpublished = true; });
  s.run(); assert.equal(s.builds(), 0);
  s.edit((w) => { w.unpublished = false; });
  s.run(); assert.equal(s.builds(), 1);
});

test("AB4: a real failure is retried once, then reported once", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run();
  s.finish(broke, ok); s.run();
  assert.deepEqual(s.notices(), []);
  s.finish(broke, ok); s.run(); s.run();
  assert.deepEqual(s.notices(), ["1.0.0 failed"]);
  assert.equal(s.world().actions.filter((a) => a === "rerun").length, 1);
});

test("AB4, AB5: waiting for a runner does not use up the retry", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run();
  for (const jobs of [[idle, idle], [broke, idle], [idle, ok]]) { s.finish(...jobs); s.run(); assert.deepEqual(s.notices(), []); }
  s.finish(ok, ok); s.run();
  assert.deepEqual(s.notices(), ["1.0.0 ready"]);
  assert.equal(s.builds(), 1);
});

test("AB5: gives up after 20 attempts without a runner", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run();
  for (let i = 0; i < 20; i++) { assert.deepEqual(s.notices(), []); s.finish(idle, ok); s.run(); }
  assert.deepEqual(s.notices(), ["1.0.0 failed"]);
  assert.equal(s.world().runs[0].run_attempt, 20);
});

test("an error while trying the patch or asking npm is not an answer", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original");
  assert.notEqual(s.watch({ APPLIES_BROKEN: "1" }).status, 0);
  s.edit((w) => { w.npmDown = true; });
  assert.notEqual(s.watch().status, 0);
  assert.deepEqual(s.state(), {}); assert.deepEqual(s.notices(), []);
});

test("a failing list of runs does not pass for a started build", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original");
  assert.notEqual(s.watch({ LIST_DOWN: "1" }).status, 0);
  s.run(); assert.equal(s.builds(), 1);
});

test("an unreadable attempt is not counted as a failure", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run();
  s.finish(idle, ok); s.edit((w) => { w.jobsDown = true; });
  assert.notEqual(s.watch().status, 0);
  assert.equal(s.state().current.status, "building");
  assert.equal(s.world().actions.includes("rerun"), false);
});

test("AB11: an interrupted start is finished with the same inputs", (t) => {
  for (const crash of [{ CRASH_BEFORE: "dispatch" }, { CRASH_AFTER: "dispatch" }]) {
    const s = setup(t); s.release("1.0.0"); s.patch("original");
    assert.notEqual(s.watch(crash).status, 0);
    const before = s.state().current;
    s.run();
    assert.equal(s.builds(), 1);
    assert.deepEqual(s.state().current, before);
    assert.equal(s.world().runs[0].inputs.title, before.title);
  }
});

test("AB11: an interrupted notice arrives exactly once and its issue ends up right", (t) => {
  for (const key of ["CRASH_BEFORE", "CRASH_AFTER"]) for (const action of ["issue", "state"]) {
    const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run(); s.finish(ok, ok);
    assert.notEqual(s.watch({ [key]: action }).status, 0);
    s.run();
    assert.deepEqual(s.notices(), ["1.0.0 ready"], `${key} ${action}`);
    assert.equal(s.world().issues[0].state, "closed");
    assert.equal(s.state().current.notify, undefined);
  }
  for (const key of ["CRASH_BEFORE", "CRASH_AFTER"]) {
    const s = ready(t); s.patch("original", "# again\n"); s.run(); s.finish(ok, ok);
    assert.notEqual(s.watch({ [key]: "comment" }).status, 0);
    s.run();
    assert.deepEqual(s.notices(), ["1.0.0 ready", "1.0.0 ready"], key);
  }
});

test("AB11: an interrupted retry is not counted twice", (t) => {
  for (const crash of [{ CRASH_BEFORE: "rerun" }, { CRASH_AFTER: "rerun" }]) {
    const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run(); s.finish(broke, ok);
    assert.notEqual(s.watch(crash).status, 0);
    s.run();
    assert.equal(s.world().runs[0].run_attempt, 2);
    assert.deepEqual(s.notices(), []);
  }
});

test("AB12: a patch pushed during a build replaces it silently", (t) => {
  for (const jobs of [[ok, ok], [broke, ok]]) {
    const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run();
    s.patch("original", "# new\n"); s.run();
    assert.equal(s.builds(), 1);
    s.finish(...jobs); s.run();
    assert.equal(s.builds(), 2); assert.deepEqual(s.notices(), []); assert.equal(s.state().ready, undefined);
    s.finish(ok, ok); s.run();
    assert.deepEqual(s.notices(), ["1.0.0 ready"]);
  }
});

test("a higher release during a build: the finished one is still reported, a failed one is not retried", (t) => {
  for (const [jobs, notices] of [[[ok, ok], ["1.0.0 ready"]], [[broke, ok], []]]) {
    const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run();
    s.release("1.1.0", "original"); s.finish(...jobs); s.run();
    assert.deepEqual(s.notices(), notices);
    assert.equal(s.state().current.version, "1.1.0"); assert.equal(s.builds(), 2);
  }
});

test("AB13: a quiet month still leaves one commit", (t) => {
  const s = ready(t);
  const count = () => s.git(s.at("origin.git"), "rev-list", "--count", "main");
  const before = count(); s.run(); assert.equal(count(), before);
  s.git(s.at("first"), "pull", "-q");
  fs.writeFileSync(s.at("first", "state.json"), JSON.stringify({ ...s.state(), checked: new Date(Date.now() - 32 * 864e5).toISOString().slice(0, 10) }));
  s.git(s.at("first"), "commit", "-qam", "old"); s.git(s.at("first"), "push", "-q");
  const old = Number(count()); s.run(); s.run();
  assert.equal(Number(count()), old + 1); assert.equal(s.notices().length, 1);
});

test("AB15: a requested rebuild of the same inputs is a new build with its own notice", (t) => {
  const s = ready(t);
  s.run({ REBUILD: "true" }); assert.equal(s.builds(), 2);
  s.finish(ok, ok); s.run();
  assert.deepEqual(s.notices(), ["1.0.0 ready", "1.0.0 ready"]);
  assert.equal(s.state().ready.run, s.world().runs[0].id);
});

test("AB15: re-running the watch that asked for a rebuild makes another distinct build", (t) => {
  const s = ready(t);
  for (const attempt of ["1", "2"]) { s.run({ REBUILD: "true", GITHUB_RUN_ID: "900", GITHUB_RUN_ATTEMPT: attempt }); s.finish(ok, ok); s.run(); }
  assert.equal(new Set(s.world().runs.map((r) => r.display_title)).size, 3);
  assert.equal(s.notices().length, 3);
});

test("an unreadable patch repository is not named", (t) => {
  const s = ready(t); fs.rmSync(s.at("patch", "change.diff"));
  const r = s.watch(); assert.notEqual(r.status, 0); assert.equal((r.stdout + r.stderr).includes("change.diff"), false);
});

test("an outsider's issue is neither used nor changed", (t) => {
  const s = setup(t); s.release("1.0.0"); s.patch("original"); s.run(); s.finish(ok, ok);
  s.edit((w) => w.issues.push({ number: 77, title: "Codex 1.0.0", state: "open", user: { login: "stranger" }, body: "x", comments: [] }));
  s.run();
  assert.equal(s.world().issues.find((i) => i.number === 77).state, "open");
  assert.deepEqual(s.notices(), ["1.0.0 ready"]);
});

test("AB10: nothing public mentions the patch", (t) => {
  const s = ready(t);
  s.release("1.1.0", "changed upstream"); s.run();
  s.patch("changed upstream"); s.run(); s.finish(broke, ok); s.run(); s.finish(broke, ok); s.run();
  const open = s.output.join("") + JSON.stringify(s.world()) + s.git(s.at("origin.git"), "log", "-p", "main", "--", "state.json");
  for (const word of [SECRET, "secret_file", "change.diff"]) assert.equal(open.includes(word), false, word);
});
