// Seals with the script and opens with the private half.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

test("a sealed directory is readable with the private key only", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sh = (command) => execFileSync("bash", ["-c", `set -euo pipefail; ${command}`], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  fs.copyFileSync(path.join(__dirname, "..", "seal.sh"), path.join(dir, "seal.sh"));
  sh("openssl genrsa -out key.pem 3072; openssl rsa -in key.pem -pubout -out result-key.pub.pem; openssl genrsa -out other.pem 3072; mkdir in; echo 'private line' > in/log.txt; bash seal.sh in result.tar; tar -xf result.tar");
  assert.equal(fs.readFileSync(path.join(dir, "result.tar")).includes("private line"), false);
  const open = (key) => spawnSync("bash", ["-c", `set -euo pipefail; openssl pkeyutl -decrypt -inkey ${key} -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -in key.enc -out k; openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -pass file:k -in data.enc | tar -xzOf - ./log.txt`], { cwd: dir, encoding: "utf8" });
  assert.equal(open("key.pem").stdout, "private line\n");
  assert.notEqual(open("other.pem").status, 0);
});
