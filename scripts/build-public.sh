#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
stage=$(mktemp -d "$PWD/runtime/frontend.XXXXXX")
trap 'rm -rf "$stage"' EXIT
pnpm --dir apps/web exec vite build --base=./ --outDir "$stage" --emptyOutDir
mkdir -p runtime/public-dist
rsync -a --exclude=/index.html --exclude=/bot-portraits/ "$stage/" runtime/public-dist/
rsync -a --delete "$stage/bot-portraits/" runtime/public-dist/bot-portraits/
mv "$stage/index.html" runtime/public-dist/index.html
