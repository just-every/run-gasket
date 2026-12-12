#!/bin/bash
# Use the committed checkout, its frozen dependencies and an empty home.
set -euo pipefail
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
work=$(mktemp -d "$RUNNER_TEMP/gasket-open.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work"/{home,tmp,gasket}
git archive HEAD | tar -x -C "$work/gasket"
cd "$work/gasket"
clean=(env -i "PATH=$work/tools/bin:$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin"
  HOME="$work/home" TMPDIR="$work/tmp" LANG=C.UTF-8 CI=true WRANGLER_SEND_METRICS=false
  PLAYWRIGHT_BROWSERS_PATH="$work/browsers" npm_config_store_dir="$work/store"
  GASKET_OPEN_CHECKOUT="$PWD" GASKET_OPEN_SCREENSHOTS="$RUNNER_TEMP/gasket-open-views")
"${clean[@]}" bash -euo pipefail <<'PREPARE'
git init -q
git add -f .
git -c user.name=Test -c user.email=test@example.invalid commit -qm 'Disposable Gasket installation'
node scripts/edition-authoring/cli.mjs check >/dev/null
npm install --prefix "$PWD/../tools" --global "$(node -p 'require("./package.json").packageManager')"
pnpm install --frozen-lockfile
pnpm run deps
pnpm exec playwright install chromium

# Compare the physical checkout package (including its dispatcher and gate)
# with the registry bytes covered by the exact resolution in the frozen lock.
version=$(node -p 'require("./package.json").devDependencies["@runeditrun/rer"]')
installed=$(realpath node_modules/@runeditrun/rer)
test "$(node -p 'require("./node_modules/@runeditrun/rer/package.json").version')" = "$version"
curl -fsS "https://registry.npmjs.org/@runeditrun/rer/-/rer-$version.tgz" -o ../rer.tgz
integrity=sha512-$(openssl dgst -sha512 -binary ../rer.tgz | openssl base64 -A)
grep -F -A1 "  '@runeditrun/rer@$version':" pnpm-lock.yaml | grep -Fx "    resolution: {integrity: $integrity}"
tar -xzf ../rer.tgz -C ..
diff -qr ../package "$installed"
cmp "$installed/modules/operator-auth/dev-gate-script.mjs" src/modules/operator-auth/dev-gate-script.mjs
echo "Frozen rer $version at $installed"
sha256sum ../rer.tgz
pnpm exec rer --version
git diff --quiet HEAD
PREPARE

# Launch unprivileged with loopback only. The PID namespace also owns any
# detached descendants if the test fails during startup or shutdown.
sudo unshare --net --pid --fork --mount-proc --kill-child bash -ec '
  ip link set lo up
  ip -brief address
  test -z "$(ip route show default)"
  test -z "$(ip -6 route show default)"
  uid=$1 gid=$2
  shift 2
  exec setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs "$@"
' -- "$(id -u)" "$(id -g)" "${clean[@]}" python3 scripts/with-linux-subreaper.py node tests/gasket/owner-open/run.mjs
diff -qr ../package node_modules/@runeditrun/rer
