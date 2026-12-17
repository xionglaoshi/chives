#!/bin/bash
set -eu
test "$(id -un)" = chives-hub-stage
umask 077
tmp=$(mktemp -d)
trap 'rm -f "$tmp/key" "$tmp/cert"; rmdir "$tmp"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 -keyout "$tmp/key" -out "$tmp/cert" 2>/dev/null
NODE_EXTRA_CA_CERTS="$tmp/cert" node oidc-test.mjs "$tmp/key"
