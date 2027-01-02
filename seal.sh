#!/bin/bash
# Encrypts a directory so that only the owner of result-key.pub.pem's private half can read it: seal.sh <directory> <file>
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
umask 077
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
openssl rand -hex 32 > "$TMP/key"
tar -C "$1" -czf - . | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -salt -pass "file:$TMP/key" -out "$TMP/data.enc"
openssl pkeyutl -encrypt -pubin -inkey "$HERE/result-key.pub.pem" -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 \
  -in "$TMP/key" -out "$TMP/key.enc"
tar -C "$TMP" -cf "$2" key.enc data.enc
