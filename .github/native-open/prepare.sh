#!/bin/bash
set -euo pipefail
npm install --prefix "$PWD/../tools" --global pnpm@10.12.4
echo "Node $(node -v), pnpm $(pnpm -v)"
git init -q
git add -f .
node scripts/edition-authoring/cli.mjs check >/dev/null
if [[ $1 == candidate ]]; then
  base=3da085ad9eb7bff814fe8e3b0c1924760e40012c
  git init -q ../base
  git -C ../base fetch -q --no-tags --no-recurse-submodules --depth=1 https://github.com/runeditrun/base.git "$base"
  git -C ../base checkout -q --detach FETCH_HEAD
  test "$(git -C ../base rev-parse HEAD)" = "$base"
  echo "Public Base $base"
  tarball=$(node ../base/scripts/rer-package.mjs --out "$PWD/..")
  echo "bb307aa49c43345882fa57064f77614e64fb68a4f1103e8d837895c1b92d8403  $tarball" | sha256sum -c
  tar -xzf "$tarball" -C ..
  cmp ../package/cli/native-owner-entry.mjs ../base/cli/native-owner-entry.mjs
  cmp ../package/modules/operator-auth/dev-gate-script.mjs ../base/modules/operator-auth/dev-gate-script.mjs
  node ../native-open/pair.mjs "$tarball"
  git add package.json pnpm-lock.yaml
  node scripts/edition-authoring/cli.mjs lock >/dev/null
  git add sources.lock.json
else
  test "$1" = released
  tarball=../release.tgz
  curl --fail --silent --show-error https://registry.npmjs.org/@runeditrun/rer/-/rer-0.2.243.tgz -o "$tarball"
  integrity=sha512-$(openssl dgst -sha512 -binary "$tarball" | openssl base64 -A)
  grep -Fq "resolution: {integrity: $integrity}" pnpm-lock.yaml
  tar -xzf "$tarball" -C ..
fi
sha256sum "$tarball"
git -c user.name=Test -c user.email=test@example.invalid commit -qm 'Disposable Gasket checkout'
node scripts/edition-authoring/cli.mjs check >/dev/null
pnpm install --frozen-lockfile
diff -qr ../package node_modules/@runeditrun/rer
pnpm run deps
pnpm exec playwright install chromium
pnpm exec playwright --version
git diff --exit-code --quiet
