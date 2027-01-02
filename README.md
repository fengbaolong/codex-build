# codex-build

Compiles a personal build of [openai/codex](https://github.com/openai/codex) (Apache-2.0) on GitHub's macOS runners.

- `watch.yml` looks for a new release twice an hour, starts a build when there is one, and reports in an issue.
  `state.json` is its memory.
- `build.yml` tests and compiles that release with a private patch. Logs and results are encrypted before
  upload (`seal.sh`), so the artifacts here are of no use to anyone else.

`node --test` runs the tests of `watch.sh` and `seal.sh`.
